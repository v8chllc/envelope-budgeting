import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import * as schema from "../db/schema";
import * as ledger from "./ledger-operations-db";
import * as actions from "./ledger-operations";
import { deleteCard, deleteEnvelope } from "./budget-operations-db";

const state = vi.hoisted(() => ({ owner: null as string | null }));
vi.mock("server-only", () => ({}));
vi.mock("./database", () => ({ getDatabase: () => database }));
vi.mock("./session", () => ({ getSettingsSession: async () => state.owner ? { user: { id: state.owner } } : null }));
const pool = new Pool({ connectionString: localTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
const database = drizzle(pool, { schema });

async function clear() {
  await pool.query('TRUNCATE "user", "folder", "card" CASCADE');
}
beforeEach(async () => {
  await clear();
  state.owner = null;
  await pool.query(`insert into "user" (id, name, email) values
    ('a', 'Example A', 'a@example.invalid'), ('b', 'Example B', 'b@example.invalid');
    insert into envelope (id, name, user_id) values ('category', 'Food', 'a');
    insert into card (id, name, format, user_id) values ('card', 'Example', 'amex', 'a')`);
});
afterAll(async () => {
  await clear();
  await pool.end();
});

async function snapshot() {
  const tables = ["budget_account", "tag", "category_tag", "card", "envelope", "ledger_transaction", "transaction_line", "import_batch", "change_log"];
  return Promise.all(tables.map(async (table) => (await pool.query(`select * from ${table} order by 1, 2`)).rows));
}
async function unchanged(action: () => Promise<unknown>, expected: unknown) {
  const before = await snapshot();
  expect(await action()).toEqual(expected);
  expect(await snapshot()).toEqual(before);
}
async function seed(owner = "a") {
  expect(await ledger.addTag(owner, { name: "Home" })).toEqual({ ok: true });
  const [tag] = await ledger.getTags(owner);
  expect(await ledger.addAccount(owner, { name: "Savings", kind: "savings", tagId: tag.id })).toEqual({ ok: true });
  const [account] = await ledger.getAccounts(owner);
  return { account, tag };
}

it("creates all account kinds, renames, sets and clears tags, and deletes unused accounts", async () => {
  const { account, tag } = await seed();
  expect(await ledger.addAccount("a", { name: "Cash", kind: "cash" })).toEqual({ ok: true });
  expect(await ledger.addAccount("a", { name: "Checking", kind: "checking" })).toEqual({ ok: true });
  expect(await ledger.editAccount("a", account.id, { name: " New savings ", kind: "savings" })).toEqual({ ok: true });
  expect(await ledger.getAccounts("a")).toContainEqual({ ...account, name: "New savings" });
  expect(await ledger.setAccountTag("a", account.id, null)).toEqual({ ok: true });
  expect(await ledger.setAccountTag("a", account.id, tag.id)).toEqual({ ok: true });
  expect(await ledger.deleteAccount("a", account.id)).toEqual({ ok: true });
  expect((await ledger.getAccounts("a")).map((row) => row.kind)).toEqual(["cash", "checking"]);
  const logs = (await database.select().from(schema.changeLog)).filter((row) => row.entityId === account.id);
  expect(logs).toHaveLength(5);
  expect(logs.every((row) => row.userId === "a" && row.actorId === "a" && row.at instanceof Date)).toBe(true);
  expect(logs).toContainEqual(expect.objectContaining({ before: account, after: { ...account, name: "New savings" } }));
});

it("refuses deletion of default-paying and transfer accounts without making changes", async () => {
  const { account } = await seed();
  await ledger.setCardDefaults("a", "card", { accountId: account.id, tagId: null });
  await unchanged(() => ledger.deleteAccount("a", account.id), { error: "This account is a card's default paying account and can't be deleted." });
  await ledger.setCardDefaults("a", "card", { accountId: null, tagId: null });
  await ledger.addAccount("a", { name: "Checking", kind: "checking" });
  const [other] = await ledger.getAccounts("a");
  await database.insert(schema.ledgerTransaction).values({
    id: "transfer", userId: "a", accountId: other.id, otherAccountId: account.id,
    kind: "transfer", date: "2026-12-21", amountCents: -100, payee: "Example transfer", source: "manual",
  });
  for (const id of [account.id, other.id]) {
    await unchanged(() => ledger.deleteAccount("a", id), { error: "This account is used by a transaction and can't be deleted." });
  }
});

it("renames tags, assigns links/defaults, clears tag everywhere and logs each removal", async () => {
  const { account, tag } = await seed();
  expect(await ledger.editTag("a", tag.id, { name: "Household" })).toEqual({ ok: true });
  expect(await ledger.setCategoryTag("a", "category", tag.id, true)).toEqual({ ok: true });
  expect(await ledger.setCategoryTag("a", "category", tag.id, false)).toEqual({ ok: true });
  expect(await ledger.setCategoryTag("a", "category", tag.id, true)).toEqual({ ok: true });
  await ledger.setCardDefaults("a", "card", { accountId: account.id, tagId: tag.id });
  expect(await ledger.getCardDefaults("a", "card")).toEqual({ accountId: account.id, tagId: tag.id });
  await database.insert(schema.importBatch).values({ id: "batch", userId: "a" });
  await database.insert(schema.ledgerTransaction).values({
    id: "transaction", userId: "a", accountId: account.id, kind: "income", date: "2026-12-21",
    amountCents: 100, payee: "Example", source: "manual", tagId: tag.id, batchId: "batch",
  });
  await database.insert(schema.transactionLine).values({ transactionId: "transaction", position: 0, amountCents: 100, envelopeId: "category" });
  const before = await database.select().from(schema.changeLog);
  expect(await ledger.deleteTag("a", tag.id, { kind: "mcp", id: "example-key" })).toEqual({ ok: true });
  expect(await ledger.getTags("a")).toEqual([]);
  expect(await ledger.getCategoryTags("a")).toEqual([]);
  expect(await ledger.getAccounts("a")).toEqual([{ ...account, tagId: null }]);
  expect(await ledger.getCardDefaults("a", "card")).toEqual({ accountId: account.id, tagId: null });
  expect(await database.select().from(schema.ledgerTransaction)).toMatchObject([{ tagId: null }]);
  const removed = (await database.select().from(schema.changeLog)).filter((row) => !before.some((previous) => previous.id === row.id));
  expect(removed.map((row) => row.entity).sort()).toEqual(["account", "card_defaults", "category_tag", "tag", "transaction"]);
  expect(removed.every((row) => row.actorKind === "mcp" && row.actorId === "example-key")).toBe(true);
  expect(removed.find((row) => row.entity === "transaction")).toMatchObject({
    batchId: "batch", before: { tagId: tag.id, lines: [{ amountCents: 100 }] }, after: { tagId: null, lines: [{ amountCents: 100 }] },
  });
});

it("removes unused category links and card defaults on legacy deletion, refusing actual transaction use", async () => {
  const { account, tag } = await seed();
  await ledger.setCategoryTag("a", "category", tag.id, true);
  await ledger.setCardDefaults("a", "card", { accountId: account.id, tagId: tag.id });
  await database.insert(schema.ledgerTransaction).values({
    id: "transaction", userId: "a", accountId: account.id, kind: "income", date: "2026-12-21",
    amountCents: 100, payee: "Example", source: "manual",
  });
  await database.insert(schema.transactionLine).values({ transactionId: "transaction", position: 0, amountCents: 100, envelopeId: "category" });
  await unchanged(() => deleteEnvelope("a", "category"), { error: "This category is used by a transaction and can't be deleted." });
  await pool.query("delete from ledger_transaction");
  expect(await deleteEnvelope("a", "category")).toEqual({ ok: true });
  expect(await ledger.getCategoryTags("a")).toEqual([]);
  expect(await deleteCard("a", "card")).toEqual({ ok: true });
  expect(await database.select().from(schema.changeLog)).toEqual(expect.arrayContaining([
    expect.objectContaining({ entity: "category_tag", before: { envelopeId: "category", tagId: tag.id }, after: null }),
    expect.objectContaining({ entity: "card_defaults", before: expect.objectContaining({ defaultAccountId: account.id, defaultTagId: tag.id }), after: null }),
  ]));
});

it("scopes accounts, tags, links and default references to the caller", async () => {
  const a = await seed("a");
  const b = await seed("b");
  await ledger.setCategoryTag("b", "category", b.tag.id, true);
  await ledger.setCardDefaults("b", "card", { accountId: b.account.id, tagId: b.tag.id });
  expect(await ledger.getAccounts("a")).toEqual([a.account]);
  expect(await ledger.getTags("a")).toEqual([a.tag]);
  expect(await ledger.getCategoryTags("a")).toEqual([]);
  expect(await ledger.getCardDefaults("a", "card")).toBeNull();
  const refused = [
    () => ledger.addAccount("a", { name: "Other", kind: "checking", tagId: b.tag.id }),
    () => ledger.editAccount("a", b.account.id, { name: "Other", kind: "checking" }),
    () => ledger.deleteAccount("a", b.account.id),
    () => ledger.editTag("a", b.tag.id, { name: "Other" }),
    () => ledger.deleteTag("a", b.tag.id),
    () => ledger.setAccountTag("a", b.account.id, a.tag.id),
    () => ledger.setAccountTag("a", a.account.id, b.tag.id),
    () => ledger.setCategoryTag("a", "category", b.tag.id, false),
    () => ledger.setCardDefaults("a", "card", { accountId: null, tagId: null }),
  ];
  for (const call of refused) await unchanged(call, null);
  await ledger.setCardDefaults("b", "card", { accountId: null, tagId: null });
  await unchanged(() => ledger.setCardDefaults("a", "card", { accountId: b.account.id, tagId: a.tag.id }), null);
  await unchanged(() => ledger.setCardDefaults("a", "card", { accountId: a.account.id, tagId: b.tag.id }), null);
});

it("session wrappers refuse signed-out reads and writes and derive owner from the session", async () => {
  const { account, tag } = await seed();
  const unsigned = [
    () => actions.getAccounts(), () => actions.getTags(), () => actions.getCategoryTags(), () => actions.getCardDefaults("card"),
    () => actions.addAccount({ name: "Extra", kind: "cash" }), () => actions.editAccount(account.id, { name: "Other", kind: "cash" }),
    () => actions.deleteAccount(account.id), () => actions.addTag({ name: "New" }), () => actions.editTag(tag.id, { name: "Other" }),
    () => actions.deleteTag(tag.id), () => actions.setAccountTag(account.id, null), () => actions.setCategoryTag("category", tag.id, true),
    () => actions.setCardDefaults("card", { accountId: account.id, tagId: tag.id }),
  ];
  for (const call of unsigned) await unchanged(call, null);
  state.owner = "b";
  expect(await actions.addAccount({ name: "Savings", kind: "cash" })).toEqual({ ok: true });
  expect(await actions.getAccounts()).toMatchObject([{ userId: "b", name: "Savings" }]);
  await unchanged(() => actions.deleteAccount(account.id), null);
});

it("rolls back ledger writes when logging fails", async () => {
  const { account, tag } = await seed();
  await pool.query(`create function fail_ledger_log() returns trigger language plpgsql as $$
    begin raise exception 'synthetic log failure'; end $$;
    create trigger fail_ledger_log before insert on change_log for each row execute function fail_ledger_log()`);
  const before = await snapshot();
  try {
    await expect(ledger.setAccountTag("a", account.id, null)).rejects.toThrow();
    await expect(ledger.deleteTag("a", tag.id)).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
  } finally {
    await pool.query("drop trigger fail_ledger_log on change_log; drop function fail_ledger_log()");
  }
});
