import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import * as schema from "../db/schema";
import * as ledger from "./ledger-operations-db";
import * as actions from "./ledger-operations";
import { getFills, getFillView, saveFill } from "./fill-operations-db";
import { getBudgetView } from "./budget-view-db";
import { setCategoryTarget } from "./target-operations-db";
import { addFolder, editFolder, deleteFolder, addEnvelope, editEnvelope, deleteCard, deleteEnvelope } from "./budget-operations-db";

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
  const tables = ["budget_account", "tag", "category_tag", "card", "envelope", "ledger_transaction", "transaction_line", "import_batch", "fill", "fill_line", "budget_setting", "change_log"];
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

it("stores optional account minimums and rejects invalid values without changing the ledger", async () => {
  const { account } = await seed();
  expect(account.minimumBalanceCents).toBeNull();
  const invalid = { error: "Enter a positive minimum balance in whole cents." };
  for (const minimumBalanceCents of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await unchanged(() => ledger.addAccount("a", { name: "Invalid minimum", kind: "cash", minimumBalanceCents }), invalid);
    await unchanged(() => ledger.editAccount("a", account.id, { name: "Renamed", kind: "cash", minimumBalanceCents }), invalid);
  }
  expect(await ledger.addAccount("a", { name: "Cash", kind: "cash", minimumBalanceCents: 1000 })).toEqual({ ok: true });
  expect(await ledger.getAccounts("a")).toContainEqual(expect.objectContaining({ name: "Cash", minimumBalanceCents: 1000 }));
  expect(await ledger.editAccount("a", account.id, { name: account.name, kind: account.kind, minimumBalanceCents: 5000 })).toEqual({ ok: true });
  expect(await ledger.editAccount("a", account.id, { name: "Example savings", kind: account.kind })).toEqual({ ok: true });
  expect(await ledger.getAccounts("a")).toContainEqual(expect.objectContaining({ id: account.id, minimumBalanceCents: 5000 }));
  expect(await ledger.editAccount("a", account.id, { name: account.name, kind: account.kind, minimumBalanceCents: null })).toEqual({ ok: true });
  expect(await ledger.getAccounts("a")).toContainEqual(expect.objectContaining({ id: account.id, minimumBalanceCents: null }));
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
  await pool.query("update envelope set user_id = 'b' where id = 'category'; update card set user_id = 'b' where id = 'card'");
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

function sample(accountId: string, overrides: Partial<ledger.TransactionInput> = {}): ledger.TransactionInput {
  return {
    accountId, kind: "income", date: "2026-12-21", payee: "Example payment", amountCents: 100,
    lines: [{ envelopeId: "category", amountCents: 100 }], source: "example", ...overrides,
  };
}

async function addTransaction(input: ledger.TransactionInput, userId = "a") {
  const result = await ledger.addTransaction(userId, input);
  expect(result).toMatchObject({ ok: true });
  if (!result || !("id" in result)) throw new Error("Missing transaction");
  return result.id;
}
async function addBatch(inputs: ledger.TransactionInput[], userId = "a") {
  const result = await ledger.saveBatch(userId, inputs, { kind: "import", id: "example-import" });
  expect(result).toMatchObject({ ok: true });
  if (!result || !("batchId" in result)) throw new Error("Missing batch");
  return result;
}

it("validates splits, category and transfer references without saving anything", async () => {
  const { account } = await seed();
  const input = sample(account.id);
  await unchanged(() => ledger.addTransaction("a", { ...input, lines: [{ envelopeId: null, amountCents: 99 }] }),
    { error: "Transaction lines must sum to the amount." });
  await unchanged(() => ledger.addTransaction("a", { ...input, lines: [{ envelopeId: "unknown", amountCents: 100 }] }),
    { error: "Choose a valid category." });
  await unchanged(() => ledger.addTransaction("a", { ...input, kind: "transfer", lines: [] }),
    { error: "Choose another account for the transfer." });
  await unchanged(() => ledger.addTransaction("a", { ...input, otherAccountId: account.id }),
    { error: "Only a transfer can name another account." });
  await ledger.addAccount("a", { name: "Checking", kind: "checking" });
  const [other] = await ledger.getAccounts("a");
  await unchanged(() => ledger.addTransaction("a", { ...input, kind: "transfer", otherAccountId: other.id }),
    { error: "A transfer cannot have category lines." });
  const transfer = await addTransaction({ ...input, kind: "transfer", otherAccountId: other.id, lines: [] });
  const split = await addTransaction({ ...input, lines: [{ envelopeId: "category", amountCents: 80 }, { envelopeId: null, amountCents: 20 }] });
  expect(await ledger.getTransaction("a", transfer)).toMatchObject({ kind: "transfer", otherAccountId: other.id, lines: [] });
  expect(await ledger.getTransaction("a", split)).toMatchObject({ lines: [{ amountCents: 80, envelopeId: "category" }, { amountCents: 20, envelopeId: null }] });
  await unchanged(() => ledger.editTransaction("a", split, { ...input, amountCents: 101 }), { error: "Transaction lines must sum to the amount." });
});

it("defaults omitted tags from the account, preserves given tags and accepts explicit clears", async () => {
  const { account, tag } = await seed();
  await ledger.addTag("a", { name: "Override" });
  const override = (await ledger.getTags("a")).find((item) => item.name === "Override")!;
  const defaulted = await addTransaction(sample(account.id));
  const supplied = await addTransaction(sample(account.id, { tagId: override.id }));
  const untagged = await addTransaction(sample(account.id, { tagId: null }));
  expect(await ledger.getTransaction("a", defaulted)).toMatchObject({ tagId: tag.id });
  expect(await ledger.getTransaction("a", supplied)).toMatchObject({ tagId: override.id });
  expect(await ledger.getTransaction("a", untagged)).toMatchObject({ tagId: null });
  expect(await ledger.editTransaction("a", supplied, sample(account.id, { payee: "Updated" }))).toEqual({ ok: true });
  expect(await ledger.getTransaction("a", supplied)).toMatchObject({ tagId: override.id });
});

it("keeps source identity immutable and unique within an account, allowing empty or absent source IDs", async () => {
  const { account } = await seed();
  const withSource = sample(account.id, { sourceId: "item" });
  const id = await addTransaction(withSource);
  await unchanged(() => ledger.addTransaction("a", withSource), { error: "A transaction with that source ID already exists on the account." });
  await unchanged(() => ledger.editTransaction("a", id, { ...withSource, source: "other" }), { error: "A saved transaction's source cannot be changed." });
  await unchanged(() => ledger.editTransaction("a", id, { ...withSource, sourceId: "other" }), { error: "A saved transaction's source cannot be changed." });
  await unchanged(() => ledger.editTransaction("a", id, { ...withSource, sourceId: null }), { error: "A saved transaction's source cannot be changed." });
  await ledger.addAccount("a", { name: "Checking", kind: "checking" });
  const [other] = await ledger.getAccounts("a");
  await addTransaction({ ...withSource, accountId: other.id });
  await addTransaction({ ...withSource, source: "other" });
  await addTransaction(sample(account.id));
  await addTransaction(sample(account.id));
  await addTransaction(sample(account.id, { sourceId: "" }));
  await addTransaction(sample(account.id, { sourceId: "" }));
  expect(await ledger.getTransactions("a")).toHaveLength(7);
});

it("saves and undoes a batch atomically despite allowed edits or deleted members", async () => {
  const { account, tag } = await seed();
  const input = sample(account.id);
  const { batchId, transactionIds: [first, second, third] } = await addBatch([input, input, input]);
  expect(await ledger.getBatch("a", batchId)).toMatchObject({ userId: "a", undoBlocked: false, undoneAt: null });
  expect(await ledger.editTransaction("a", first, { ...input, cleared: true, notes: "Example note", payee: "Changed", tagId: null })).toEqual({ ok: true });
  await ledger.deleteTag("a", tag.id);
  expect(await ledger.deleteTransaction("a", second)).toEqual({ ok: true });
  const beforeUndo = await ledger.getChangeLog("a");
  expect(await ledger.undoBatch("a", batchId)).toEqual({ ok: true });
  expect(await ledger.getTransactions("a")).toEqual([]);
  expect(await ledger.getBatch("a", batchId)).toMatchObject({ undoBlocked: false, undoneAt: expect.any(Date) });
  const changes = (await ledger.getChangeLog("a")).filter((row) => !beforeUndo.some((prior) => prior.id === row.id));
  expect(changes).toHaveLength(3);
  expect(changes).toEqual(expect.arrayContaining([
    expect.objectContaining({ entity: "transaction", entityId: first, batchId, before: expect.objectContaining({ notes: "Example note", lines: expect.any(Array) }), after: null }),
    expect.objectContaining({ entity: "transaction", entityId: third, batchId, after: null }),
    expect.objectContaining({ entity: "batch", entityId: batchId, batchId, after: expect.objectContaining({ undoneAt: expect.any(String) }) }),
  ]));
  await unchanged(() => ledger.undoBatch("a", batchId), { error: "This batch has already been undone." });
});

it.each(["amount", "account", "other account", "date", "kind", "lines"] as const)("permanently refuses undo after a %s change, even after reverting or deleting", async (field) => {
  const { account } = await seed();
  await ledger.addAccount("a", { name: "Checking", kind: "checking" });
  await ledger.addAccount("a", { name: "Cash", kind: "cash" });
  const [cash, checking] = await ledger.getAccounts("a");
  const input = field === "other account"
    ? sample(account.id, { kind: "transfer", otherAccountId: cash.id, lines: [] })
    : sample(account.id);
  const { batchId, transactionIds: [id] } = await addBatch([input, input]);
  const changes: Record<typeof field, Partial<ledger.TransactionEdit>> = {
    amount: { amountCents: 101, lines: [{ envelopeId: "category", amountCents: 101 }] },
    account: { accountId: checking.id },
    "other account": { otherAccountId: checking.id },
    date: { date: "2026-12-22" },
    kind: { kind: "adjustment" },
    lines: { lines: [{ envelopeId: null, amountCents: 100 }] },
  };
  expect(await ledger.editTransaction("a", id, { ...input, ...changes[field] })).toEqual({ ok: true });
  expect(await ledger.editTransaction("a", id, input)).toEqual({ ok: true });
  expect(await ledger.deleteTransaction("a", id)).toEqual({ ok: true });
  expect(await ledger.getBatch("a", batchId)).toMatchObject({ undoBlocked: true });
  await unchanged(() => ledger.undoBatch("a", batchId), { error: "This batch cannot be undone because its transactions have changed." });
});

it("rejects a whole batch if validation, source uniqueness or audit insertion fails", async () => {
  const { account } = await seed();
  const input = sample(account.id, { sourceId: "same" });
  await unchanged(() => ledger.saveBatch("a", [input, { ...input, amountCents: 1 }]), { error: "Transaction lines must sum to the amount." });
  await unchanged(() => ledger.saveBatch("a", [input, input]), { error: "A transaction with that source ID already exists on the account." });
  await pool.query(`create function fail_ledger_log() returns trigger language plpgsql as $$
    begin if NEW.entity = 'transaction' then raise exception 'synthetic log failure'; end if; return NEW; end $$;
    create trigger fail_ledger_log before insert on change_log for each row execute function fail_ledger_log()`);
  const before = await snapshot();
  try {
    await expect(ledger.saveBatch("a", [input])).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
  } finally {
    await pool.query("drop trigger fail_ledger_log on change_log; drop function fail_ledger_log()");
  }
});

it("rolls back undo and protected edits if their audit fails", async () => {
  const { account } = await seed();
  const input = sample(account.id);
  const { batchId, transactionIds: [id] } = await addBatch([input]);
  await pool.query(`create function fail_ledger_log() returns trigger language plpgsql as $$
    begin if NEW.entity = 'batch' then raise exception 'synthetic log failure'; end if; return NEW; end $$;
    create trigger fail_ledger_log before insert on change_log for each row execute function fail_ledger_log()`);
  const before = await snapshot();
  try {
    await expect(ledger.editTransaction("a", id, { ...input, date: "2026-12-22" })).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
    await expect(ledger.undoBatch("a", batchId)).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
  } finally {
    await pool.query("drop trigger fail_ledger_log on change_log; drop function fail_ledger_log()");
  }
});

it("scopes transaction/batch reads and writes, transfer references and logs", async () => {
  const a = await seed("a");
  const b = await seed("b");
  const own = await addBatch([sample(a.account.id)], "a");
  await pool.query("insert into envelope (id, name, user_id) values ('category-b', 'Food', 'b')");
  const other = await addBatch([sample(b.account.id, { lines: [{ envelopeId: "category-b", amountCents: 100 }] })], "b");
  const [id] = other.transactionIds;
  expect(await ledger.getTransactions("a")).toMatchObject([{ id: own.transactionIds[0], userId: "a" }]);
  expect(await ledger.getBatches("a")).toMatchObject([{ id: own.batchId, userId: "a" }]);
  expect(await ledger.getTransaction("a", id)).toBeNull();
  expect(await ledger.getBatch("a", other.batchId)).toBeNull();
  expect((await ledger.getChangeLog("a")).every((row) => row.userId === "a")).toBe(true);
  for (const call of [
    () => ledger.addTransaction("a", sample(b.account.id)),
    () => ledger.addTransaction("a", sample(a.account.id, { kind: "transfer", otherAccountId: b.account.id, lines: [] })),
    () => ledger.addTransaction("a", sample(a.account.id, { tagId: b.tag.id })),
    () => ledger.editTransaction("a", id, sample(a.account.id)),
    () => ledger.editTransaction("a", own.transactionIds[0], sample(b.account.id)),
    () => ledger.deleteTransaction("a", id),
    () => ledger.saveBatch("a", [sample(a.account.id), sample(b.account.id)]),
    () => ledger.undoBatch("a", other.batchId),
  ]) await unchanged(call, null);
});

it("calculates account, cleared, category and Available balances with signed multi-tag cent shares", async () => {
  await ledger.addTag("a", { name: "Zulu" });
  await ledger.addTag("a", { name: "Alpha" });
  await ledger.addTag("a", { name: "Middle" });
  const [alpha, middle, zulu] = await ledger.getTags("a");
  await ledger.addAccount("a", { name: "Bank", kind: "checking", tagId: alpha.id });
  await ledger.addAccount("a", { name: "Savings", kind: "savings", tagId: zulu.id });
  await ledger.addAccount("a", { name: "Cash", kind: "cash" });
  const [bank, cash, savings] = await ledger.getAccounts("a");
  await pool.query(`insert into envelope (id, user_id, name) values
    ('negative', 'a', 'Negative'), ('untagged', 'a', 'Untagged')`);
  for (const item of [zulu, middle, alpha]) {
    await ledger.setCategoryTag("a", "category", item.id, true);
    await ledger.setCategoryTag("a", "negative", item.id, true);
  }
  await addTransaction(sample(bank.id, {
    amountCents: 1000, cleared: true, tagId: middle.id,
    lines: [{ envelopeId: "category", amountCents: 101 }, { envelopeId: "untagged", amountCents: 100 }, { envelopeId: null, amountCents: 799 }],
  }));
  await addTransaction(sample(bank.id, {
    kind: "expense", amountCents: -5, lines: [{ envelopeId: "negative", amountCents: -5 }],
  }));
  await addTransaction(sample(bank.id, {
    kind: "transfer", amountCents: -200, otherAccountId: savings.id, cleared: true, lines: [],
  }));
  await addTransaction(sample(cash.id, {
    kind: "adjustment", amountCents: 100, lines: [{ envelopeId: null, amountCents: 100 }],
  }));
  // 101 / 3 allocates 34, 34, 33; -5 / 3 allocates -2, -2, -1.
  const expected = {
    accounts: [
      { accountId: bank.id, balanceCents: 795, clearedBalanceCents: 800 },
      { accountId: cash.id, balanceCents: 100, clearedBalanceCents: 0 },
      { accountId: savings.id, balanceCents: 200, clearedBalanceCents: 200 },
    ],
    categories: [
      { envelopeId: "category", balanceCents: 101 },
      { envelopeId: "negative", balanceCents: -5 },
      { envelopeId: "untagged", balanceCents: 100 },
    ],
    availableCents: 899,
    availableByTag: [
      { tagId: alpha.id, availableCents: 763 },
      { tagId: middle.id, availableCents: -32 },
      { tagId: zulu.id, availableCents: 168 },
    ],
  };
  expect(await ledger.getBalances("a")).toEqual(expected);
  const view = await getBudgetView("a", "2026-12-21");
  expect(view.available).toEqual({ accountsCents: BigInt(1095), envelopesCents: BigInt(196), availableCents: BigInt(899), untaggedCategories: ["Untagged"] });
  expect(view.tags).toEqual([
    { tagId: alpha.id, name: "Alpha", accountNames: ["Bank"], accountsCents: BigInt(795), envelopesCents: BigInt(32), availableCents: BigInt(763), sharedCategories: expect.arrayContaining(["Food", "Negative"]) },
    { tagId: middle.id, name: "Middle", accountNames: [], accountsCents: BigInt(0), envelopesCents: BigInt(32), availableCents: BigInt(-32), sharedCategories: expect.arrayContaining(["Food", "Negative"]) },
    { tagId: zulu.id, name: "Zulu", accountNames: ["Savings"], accountsCents: BigInt(200), envelopesCents: BigInt(32), availableCents: BigInt(168), sharedCategories: expect.arrayContaining(["Food", "Negative"]) },
  ]);
  state.owner = "a";
  expect(await actions.getBalances()).toEqual(expected);
  // The tag on a transaction is independent of the account and category tags.
  const [transaction] = (await ledger.getTransactions("a")).filter((row) => row.amountCents === 1000);
  expect(await ledger.editTransaction("a", transaction.id, {
    ...sample(bank.id, { amountCents: 1000, cleared: true, tagId: zulu.id,
      lines: [{ envelopeId: "category", amountCents: 101 }, { envelopeId: "untagged", amountCents: 100 }, { envelopeId: null, amountCents: 799 }] }),
  })).toEqual({ ok: true });
  expect(await ledger.getBalances("a")).toEqual(expected);
});

it("calculates signed allocation remainders separately and recomputes after tag and transaction changes", async () => {
  await ledger.addTag("a", { name: "Beta" });
  await ledger.addTag("a", { name: "Alpha" });
  const [alpha, beta] = await ledger.getTags("a");
  await ledger.addAccount("a", { name: "Cash", kind: "cash", tagId: alpha.id });
  const [account] = await ledger.getAccounts("a");
  for (const item of [beta, alpha]) await ledger.setCategoryTag("a", "category", item.id, true);
  const input = sample(account.id, { amountCents: -3, kind: "expense", lines: [{ envelopeId: "category", amountCents: -3 }] });
  const id = await addTransaction(input);
  expect(await ledger.getBalances("a")).toMatchObject({
    availableCents: 0, availableByTag: [{ tagId: alpha.id, availableCents: -1 }, { tagId: beta.id, availableCents: 1 }],
  });
  const view = await getBudgetView("a");
  expect(view.tags).toMatchObject([
    { tagId: alpha.id, accountsCents: BigInt(-3), envelopesCents: BigInt(-2), availableCents: BigInt(-1) },
    { tagId: beta.id, accountsCents: BigInt(0), envelopesCents: BigInt(-1), availableCents: BigInt(1) },
  ]);
  expect(view.envelopes).toMatchObject([{ id: "category", balanceCents: -3, tagIds: [alpha.id, beta.id] }]);
  await ledger.editTransaction("a", id, { ...input, amountCents: 3, kind: "income", lines: [{ envelopeId: "category", amountCents: 3 }] });
  expect(await ledger.getBalances("a")).toMatchObject({
    availableCents: 0, availableByTag: [{ tagId: alpha.id, availableCents: 1 }, { tagId: beta.id, availableCents: -1 }],
  });
  await ledger.editTag("a", beta.id, { name: "Aardvark" });
  expect(await ledger.getBalances("a")).toMatchObject({
    availableByTag: [{ tagId: beta.id, availableCents: -2 }, { tagId: alpha.id, availableCents: 2 }],
  });
  await ledger.deleteTransaction("a", id);
  expect(await ledger.getBalances("a")).toMatchObject({
    accounts: [{ accountId: account.id, balanceCents: 0, clearedBalanceCents: 0 }],
    availableCents: 0, availableByTag: [{ tagId: beta.id, availableCents: 0 }, { tagId: alpha.id, availableCents: 0 }],
  });
  await pool.query("insert into envelope (id, user_id, name) values ('untagged', 'a', 'Untagged')");
  await addTransaction(sample(account.id, {
    amountCents: 15, lines: [
      { envelopeId: "category", amountCents: 3 }, { envelopeId: "untagged", amountCents: 7 }, { envelopeId: null, amountCents: 5 },
    ],
  }));
  const withUntagged = await getBudgetView("a");
  expect(withUntagged.available).toEqual({ accountsCents: BigInt(15), envelopesCents: BigInt(10), availableCents: BigInt(5), untaggedCategories: ["Untagged"] });
  expect(withUntagged.tags).toMatchObject([
    { tagId: beta.id, accountsCents: BigInt(0), envelopesCents: BigInt(2), availableCents: BigInt(-2), sharedCategories: ["Food"] },
    { tagId: alpha.id, accountsCents: BigInt(15), envelopesCents: BigInt(1), availableCents: BigInt(14), sharedCategories: ["Food"] },
  ]);

});

it("balances ignore the other user's ledger, tag links and accounts", async () => {
  const a = await seed("a");
  const b = await seed("b");
  await ledger.setCategoryTag("a", "category", a.tag.id, true);
  await pool.query("insert into envelope (id, name, user_id) values ('category-b', 'Food', 'b')");
  await ledger.setCategoryTag("b", "category-b", b.tag.id, true);
  await addTransaction(sample(a.account.id, { amountCents: 100, lines: [{ envelopeId: "category", amountCents: 25 }, { envelopeId: null, amountCents: 75 }] }), "a");
  const before = await ledger.getBalances("a");
  expect(before).toEqual({
    accounts: [{ accountId: a.account.id, balanceCents: 100, clearedBalanceCents: 0 }],
    categories: [{ envelopeId: "category", balanceCents: 25 }],
    availableCents: 75,
    availableByTag: [{ tagId: a.tag.id, availableCents: 75 }],
  });
  await addBatch([sample(b.account.id, { amountCents: 999, cleared: true, lines: [{ envelopeId: "category-b", amountCents: 999 }] })], "b");
  expect(await ledger.getBalances("a")).toEqual(before);
  expect(await ledger.getBalances("b")).toEqual({
    accounts: [{ accountId: b.account.id, balanceCents: 999, clearedBalanceCents: 999 }],
    categories: [{ envelopeId: "category-b", balanceCents: 999 }], availableCents: 0,
    availableByTag: [{ tagId: b.tag.id, availableCents: 0 }],
  });
  await setCategoryTarget("a", { kind: "user", id: "a" }, { envelopeId: "category", effectiveDate: "2026-12-01", amountCents: 100, cadence: "monthly", dueDate: "2026-12-31" });
  await setCategoryTarget("b", { kind: "user", id: "b" }, { envelopeId: "category-b", effectiveDate: "2026-12-01", amountCents: 999, cadence: "monthly", dueDate: "2026-12-31" });
  const view = await getBudgetView("a", "2026-12-21");
  expect(view.envelopes).toMatchObject([{ id: "category", balanceCents: 25, tagIds: [a.tag.id], target: { amountCents: 100, progress: { expectedCents: 68 } } }]);
  expect(view.tags.map((item) => item.tagId)).toEqual([a.tag.id]);
  expect(view.available.availableCents).toBe(BigInt(75));
  await unchanged(() => actions.getBalances(), null);
});

it("calculates exact sums even when intermediate totals exceed the safe integer range", async () => {
  const { account } = await seed();
  const max = Number.MAX_SAFE_INTEGER;
  for (const amount of [max, max, -max]) {
    await addTransaction(sample(account.id, { amountCents: amount, lines: [{ envelopeId: null, amountCents: amount }] }));
  }
  expect(await ledger.getBalances("a")).toMatchObject({ availableCents: max, accounts: [{ balanceCents: max }] });
  await addTransaction(sample(account.id, { amountCents: 1, lines: [{ envelopeId: null, amountCents: 1 }] }));
  await expect(ledger.getBalances("a")).rejects.toThrow("supported whole-cent range");
});

it.each(["expense", "income", "adjustment"] as const)("refuses zero-amount %s without lines on create, edit and import", async (kind) => {
  const { account } = await seed();
  const valid = sample(account.id, { kind, amountCents: 0, lines: [{ envelopeId: null, amountCents: 0 }] });
  const id = await addTransaction(valid);
  const invalid = { ...valid, lines: [] };
  const refusal = { error: "Enter at least one transaction line." };
  await unchanged(() => ledger.addTransaction("a", invalid), refusal);
  await unchanged(() => ledger.editTransaction("a", id, invalid), refusal);
  await unchanged(() => ledger.saveBatch("a", [valid, invalid]), refusal);
});

async function expectSafeError(call: () => Promise<unknown>, message: string) {
  try {
    await call();
    throw new Error("Expected operation to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(message);
    expect((error as Error).cause).toBeUndefined();
    expect(Object.keys(error as Error)).toEqual([]);
  }
}

it("sanitizes audit failures at ledger settings, transaction and existing delete operation boundaries", async () => {
  const { account, tag } = await seed();
  await ledger.addAccount("a", { name: "Unused", kind: "cash" });
  const unused = (await ledger.getAccounts("a")).find((item) => item.name === "Unused")!;
  await ledger.setCategoryTag("a", "category", tag.id, true);
  await ledger.setCardDefaults("a", "card", { accountId: account.id, tagId: tag.id });
  const input = sample(account.id, { payee: "Synthetic private payee marker", notes: "Synthetic private note marker",
    lines: [{ envelopeId: null, amountCents: 100 }] });
  const id = await addTransaction(input);
  const { batchId } = await addBatch([input]);
  // Raise a uniqueness-shaped failure unrelated to names or source identity.
  // Drizzle includes the attempted before/after values in its query exception.
  await pool.query(`create function fail_ledger_log() returns trigger language plpgsql as $$
    begin raise exception 'Synthetic private audit marker: %', NEW using errcode = '23505', constraint = 'synthetic_audit_constraint'; end $$;
    create trigger fail_ledger_log before insert on change_log for each row execute function fail_ledger_log()`);
  const before = await snapshot();
  try {
    state.owner = "a";
    const settings = [
      () => actions.addAccount({ name: "Another", kind: "cash" }),
      () => actions.editAccount(account.id, { name: "Changed", kind: "cash" }),
      () => actions.deleteAccount(unused.id),
      () => actions.addTag({ name: "Another" }),
      () => actions.editTag(tag.id, { name: "Changed" }),
      () => actions.deleteTag(tag.id),
      () => actions.setAccountTag(account.id, null),
      () => actions.setCategoryTag("category", tag.id, false),
      () => actions.setCardDefaults("card", { accountId: null, tagId: null }),
    ];
    for (const call of settings) {
      await expectSafeError(call, "Unable to update ledger settings.");
      expect(await snapshot()).toEqual(before);
    }
    const transactions = [
      () => actions.addTransaction(input),
      () => actions.editTransaction(id, { ...input, notes: "Changed" }),
      () => actions.deleteTransaction(id),
      () => actions.saveBatch([input]),
      () => actions.undoBatch(batchId),
    ];
    for (const call of transactions) {
      await expectSafeError(call, "Unable to update the transaction ledger.");
      expect(await snapshot()).toEqual(before);
    }
    for (const call of [() => deleteEnvelope("a", "category"), () => deleteCard("a", "card")]) {
      await expectSafeError(call, "Unable to update settings.");
      expect(await snapshot()).toEqual(before);
    }
    // Let the earlier tag-cleanup audit writes succeed, then fail specifically
    // on the transaction snapshot containing the synthetic payee and note.
    await pool.query(`create or replace function fail_ledger_log() returns trigger language plpgsql as $$
      begin
        if NEW.entity = 'transaction' then raise exception 'Synthetic private audit marker: %', NEW; end if;
        return NEW;
      end $$`);
    await expectSafeError(() => actions.deleteTag(tag.id), "Unable to update ledger settings.");
    expect(await snapshot()).toEqual(before);
  } finally {
    await pool.query("drop trigger fail_ledger_log on change_log; drop function fail_ledger_log()");
  }
});

it("sanitizes read query exceptions without retaining their parameters", async () => {
  const { account, tag } = await seed();
  await ledger.setCardDefaults("a", "card", { accountId: account.id, tagId: tag.id });
  const invalidOwner = "Synthetic private marker\0";
  for (const call of [
    () => ledger.getAccounts(invalidOwner), () => ledger.getTags(invalidOwner),
    () => ledger.getCategoryTags(invalidOwner), () => ledger.getCardDefaults(invalidOwner, "card"),
    () => ledger.getTransactions(invalidOwner), () => ledger.getTransaction(invalidOwner, "transaction"),
    () => ledger.getBatches(invalidOwner), () => ledger.getBatch(invalidOwner, "batch"),
    () => ledger.getChangeLog(invalidOwner), () => ledger.getBalances(invalidOwner),
  ]) await expectSafeError(call, "Unable to read the transaction ledger.");
});

it("preserves named duplicate account and tag results", async () => {
  const { account, tag } = await seed();
  await unchanged(() => ledger.addAccount("a", { name: account.name.toUpperCase(), kind: "cash" }), { error: "An account with that name already exists." });
  await unchanged(() => ledger.addTag("a", { name: tag.name.toUpperCase() }), { error: "A tag with that name already exists." });
});

it("refuses empty and duplicate account names on add and edit without saving or logging", async () => {
  const { account } = await seed();
  expect(await ledger.addAccount("a", { name: "Cash", kind: "cash" })).toEqual({ ok: true });
  await unchanged(() => ledger.addAccount("a", { name: " ", kind: "cash" }), { error: "Enter a name." });
  await unchanged(() => ledger.editAccount("a", account.id, { name: " ", kind: "cash" }), { error: "Enter a name." });
  await unchanged(() => ledger.addAccount("a", { name: "CASH", kind: "checking" }), { error: "An account with that name already exists." });
  await unchanged(() => ledger.editAccount("a", account.id, { name: "CASH", kind: "checking" }), { error: "An account with that name already exists." });
});

it("previews mixed import rows without ledger or log writes, saves normalized rows once, and logs the MCP actor", async () => {
  const { account } = await seed();
  const actor = { kind: "mcp", id: "example-key-id" } as const;
  const row = {
    accountId: account.id, kind: "expense", date: "2026-12-20", payee: "Example market",
    amountCents: -400, source: "example-bank", lines: [{ envelopeId: "category", amountCents: -400 }],
  } as const;
  const rows = [
    { ...row, sourceId: "example-1" },
    { ...row, sourceId: "example-1" },
    { ...row, payee: "Example cafe" },
    { ...row, payee: "Example cafe" },
    { ...row, amountCents: -500 },
    null,
  ];
  const before = await snapshot();
  const preview = await ledger.previewImport("a", rows);
  expect(preview.rows.map(({ status }) => status)).toEqual(["added", "skipped", "added", "added", "refused", "refused"]);
  expect(preview.rows.every(({ reason }) => reason.length > 0)).toBe(true);
  expect(await snapshot()).toEqual(before);
  expect(await ledger.saveImportPreview("b", preview.previewId, actor)).toBeNull();

  const results = await Promise.all([
    ledger.saveImportPreview("a", preview.previewId, actor),
    ledger.saveImportPreview("a", preview.previewId, actor),
  ]);
  const transactionIds = results.flatMap((result) => result && "ok" in result ? result.transactionIds : []);
  expect(transactionIds).toHaveLength(3);
  const transactions = await ledger.getTransactions("a");
  expect(transactions.map(({ payee }) => payee).sort()).toEqual(["Example cafe", "Example cafe", "Example market"]);
  expect(transactions.every(({ amountCents, tagId }) => amountCents === -400 && tagId === account.tagId)).toBe(true);
  expect(await ledger.getBatches("a")).toHaveLength(1);
  const logs = (await ledger.getChangeLog("a")).filter(({ actorKind }) => actorKind === "mcp");
  expect(logs).toHaveLength(4);
  expect(logs.every(({ actorId }) => actorId === actor.id)).toBe(true);
  const overlapping = await ledger.previewImport("a", [
    ...rows.slice(0, 4), { ...row, payee: "Example bookstore" },
  ]);
  expect(overlapping.rows.map(({ status }) => status)).toEqual(["skipped", "skipped", "skipped", "skipped", "added"]);
});

it("refuses stale previews atomically after any owner ledger change but ignores another owner's log", async () => {
  const { account } = await seed();
  const actor = { kind: "mcp", id: "example-key-id" } as const;
  const row = {
    accountId: account.id, kind: "income", date: "2026-12-20", payee: "Example refund", amountCents: 400,
    source: "example-bank", lines: [{ envelopeId: null, amountCents: 400 }],
  };
  const preview = await ledger.previewImport("a", [row]);
  const stale = await ledger.previewImport("a", [row]);
  await seed("b");
  expect(await ledger.saveImportPreview("a", preview.previewId, actor)).toMatchObject({ ok: true });
  await unchanged(() => ledger.saveImportPreview("a", stale.previewId, actor), { error: "The ledger changed since this preview." });
  const newPreview = await ledger.previewImport("a", [{ ...row, payee: "Another refund" }]);
  await ledger.editAccount("a", account.id, { name: "Example renamed", kind: "savings" });
  await unchanged(() => ledger.saveImportPreview("a", newPreview.previewId, actor), { error: "The ledger changed since this preview." });
  const skipped = await ledger.previewImport("a", [row]);
  expect(skipped.rows[0].status).toBe("skipped");
  await unchanged(() => ledger.saveImportPreview("a", skipped.previewId, actor), { ok: true, batchId: null, transactionIds: [] });
});

it("matches legacy batch rows, keeps fingerprints across edits, and allows import again after undo", async () => {
  const { account } = await seed();
  const actor = { kind: "mcp", id: "example-key-id" } as const;
  const row = {
    accountId: account.id, kind: "expense", date: "2026-12-20", payee: "Example market", amountCents: -400,
    source: "example-bank", lines: [{ envelopeId: null, amountCents: -400 }],
  } satisfies ledger.TransactionInput;
  await ledger.saveBatch("a", [row]);
  const preview = await ledger.previewImport("a", [row, row]);
  expect(preview.rows.map(({ status }) => status)).toEqual(["skipped", "added"]);
  const saved = await ledger.saveImportPreview("a", preview.previewId, actor);
  if (!saved || !("ok" in saved) || !saved.batchId) throw new Error("Expected a saved batch.");
  await ledger.editTransaction("a", saved.transactionIds[0], { ...row, payee: "Edited example market" });
  expect((await ledger.previewImport("a", [row, row])).rows.map(({ status }) => status)).toEqual(["skipped", "skipped"]);
  await ledger.undoBatch("a", saved.batchId, actor);
  expect((await ledger.previewImport("a", [row, row])).rows.map(({ status }) => status)).toEqual(["skipped", "added"]);
});

it("refuses foreign import categories and accounts", async () => {
  const { account } = await seed();
  const other = await seed("b");
  await pool.query("insert into envelope (id, name, user_id) values ('foreign', 'Foreign category', 'b')");
  const row = {
    accountId: account.id, kind: "expense", date: "2026-12-20", payee: "Example market", amountCents: -400,
    source: "example-bank", lines: [{ envelopeId: null, amountCents: -400 }],
  };
  const preview = await ledger.previewImport("a", [
    { ...row, accountId: other.account.id },
    { ...row, lines: [{ envelopeId: "foreign", amountCents: -400 }] },
  ]);
  expect(preview.rows).toEqual(Array.from({ length: 2 }, () => ({ status: "refused", reason: "Record not found." })));
});

it("preserves export occurrence ordinals when a refused row is repaired later", async () => {
  const { account } = await seed();
  const actor = { kind: "mcp", id: "example-key-id" } as const;
  const row = {
    accountId: account.id, kind: "expense", date: "2026-12-20", payee: "Example market", amountCents: -400,
    source: "example-bank", lines: [{ envelopeId: null, amountCents: -400 }],
  };
  const preview = await ledger.previewImport("a", [{ ...row, lines: [] }, row]);
  expect(preview.rows.map(({ status }) => status)).toEqual(["refused", "added"]);
  await ledger.saveImportPreview("a", preview.previewId, actor);
  const repaired = await ledger.previewImport("a", [row, row]);
  expect(repaired.rows.map(({ status }) => status)).toEqual(["added", "skipped"]);
});

it("saves fills atomically against live Available, updates shared-tag balances, and protects categories and deposits", async () => {
  const { account, tag } = await seed();
  await ledger.addTag("a", { name: "Work" });
  const work = (await ledger.getTags("a")).find((item) => item.name === "Work")!;
  await ledger.setCategoryTag("a", "category", tag.id, true);
  await ledger.setCategoryTag("a", "category", work.id, true);
  await database.insert(schema.envelope).values({ id: "foreign", name: "Foreign", userId: "b" });
  await database.insert(schema.ledgerTransaction).values([
    { id: "deposit", userId: "a", accountId: account.id, kind: "income", date: "2026-12-21", amountCents: 1000, payee: "Example", source: "manual" },
  ]);
  const actor = { kind: "user", id: "a" } as const;
  const draft = { name: "Example fill", date: "2026-12-21", depositId: "deposit", lines: [{ envelopeId: "category", amountCents: 101 }] };
  const before = await ledger.getBalances("a");
  expect((await getFillView("a")).deposits).toMatchObject([{ id: "deposit", tagId: tag.id }]);
  await unchanged(() => saveFill("a", actor, { ...draft, lines: [{ envelopeId: "category", amountCents: 1001 }] }), { error: "The fill exceeds Available." });
  await unchanged(() => saveFill("a", actor, { ...draft, lines: [{ envelopeId: "foreign", amountCents: 1 }] }), { error: "Category not found." });
  await unchanged(() => saveFill("b", { kind: "user", id: "b" }, { ...draft, lines: [{ envelopeId: "foreign", amountCents: 1 }] }), { error: "Deposit is unavailable." });
  const saved = await saveFill("a", actor, draft);
  expect(saved).toMatchObject({ ok: true });
  const after = await ledger.getBalances("a");
  expect(after.accounts).toEqual(before.accounts);
  expect(after.availableCents).toBe(before.availableCents - 101);
  expect(after.categories).toContainEqual({ envelopeId: "category", balanceCents: 101 });
  expect(after.availableByTag).toEqual([{ tagId: tag.id, availableCents: 949 }, { tagId: work.id, availableCents: -50 }]);
  expect((await getFillView("a")).deposits).toEqual([]);
  await unchanged(() => saveFill("a", actor, draft), { error: "Deposit is unavailable." });
  await unchanged(() => deleteEnvelope("a", "category"), { error: "This category is used by a fill and can't be deleted." });
  expect(await ledger.deleteTransaction("a", "deposit")).toEqual({ ok: true });
  expect(await getFills("a")).toEqual([expect.objectContaining({ depositId: null, lines: [expect.objectContaining({ amountCents: 101 })] })]);
  const logs = (await database.select().from(schema.changeLog)).filter((row) => row.entity === "fill");
  expect(logs).toHaveLength(2);
  expect(logs).toContainEqual(expect.objectContaining({ before: expect.objectContaining({ depositId: "deposit" }), after: expect.objectContaining({ depositId: null }) }));
});

it("keeps a fill when its deposit batch is undone, logging the cleared deposit", async () => {
  const { account } = await seed();
  const batch = await ledger.saveBatch("a", [{ accountId: account.id, kind: "income", date: "2026-12-21",
    payee: "Example", amountCents: 1000, source: "manual", lines: [{ envelopeId: null, amountCents: 1000 }] }]);
  if (!batch || !("ok" in batch)) throw new Error("Expected saved batch");
  const actor = { kind: "user", id: "a" } as const;
  expect(await saveFill("a", actor, { name: "Example fill", date: "2026-12-21", depositId: batch.transactionIds[0],
    lines: [{ envelopeId: "category", amountCents: 50 }] })).toMatchObject({ ok: true });
  expect(await ledger.undoBatch("a", batch.batchId)).toEqual({ ok: true });
  expect(await getFills("a")).toEqual([expect.objectContaining({ depositId: null, lines: [expect.objectContaining({ amountCents: 50 })] })]);
  expect((await database.select().from(schema.changeLog)).filter((row) => row.entity === "fill")).toContainEqual(expect.objectContaining({ batchId: batch.batchId }));
});

it("invalidates import previews on every folder and category mutation", async () => {
  const { account } = await seed();
  const actor = { kind: "mcp", id: "example-key-id" } as const;
  const row = { accountId: account.id, kind: "income", date: "2026-12-20", payee: "Example refund", amountCents: 400,
    source: "example-bank", lines: [{ envelopeId: null, amountCents: 400 }] };
  let folderId = "";
  let categoryId = "";
  for (const operation of [
    async () => { const result = await addFolder("a", { name: "Example folder", parentFolderId: null }); if (result && "ok" in result) folderId = result.id!; return result; },
    () => editFolder("a", folderId, { name: "Renamed", parentFolderId: null }),
    async () => { const result = await addEnvelope("a", { name: "Example category", folderId }); if (result && "ok" in result) categoryId = result.id!; return result; },
    () => editEnvelope("a", categoryId, { name: "Renamed", folderId: null }),
    () => deleteEnvelope("a", categoryId),
    () => deleteFolder("a", folderId),
  ]) {
    const preview = await ledger.previewImport("a", [row]);
    expect(await operation()).toMatchObject({ ok: true });
    await unchanged(() => ledger.saveImportPreview("a", preview.previewId, actor), { error: "The ledger changed since this preview." });
  }
});
