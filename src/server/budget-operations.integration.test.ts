import { betterAuth } from "better-auth";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import * as schema from "../db/schema";
import { envelopePath } from "../lib/budget-tree";
import { createAuthOptions } from "./auth-options";
import { parseServerConfig } from "./config";

const state = vi.hoisted(() => ({ auth: undefined as unknown, config: undefined as unknown, headers: new Headers() }));
vi.mock("server-only", () => ({}));
vi.mock("./database", () => ({ getDatabase: () => database }));
vi.mock("./auth", () => ({ getAuth: () => state.auth, getSettingsAuth: () => state.auth }));
vi.mock("./env", () => ({ getServerConfig: () => state.config }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));
import * as ledger from "./ledger-operations";
import { addCard, addEnvelope, addFolder, deleteCard, deleteEnvelope, deleteFolder, editCard, editEnvelope, editFolder, getBudgetTree, getCards } from "./budget-operations";

const databaseUrl = localTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const pool = new Pool({ connectionString: databaseUrl });
const database = drizzle(pool, { schema });
const environment = {
  NODE_ENV: "test", DATABASE_URL: databaseUrl, BETTER_AUTH_URL: "http://localhost:3000",
  BETTER_AUTH_SECRET: "synthetic-settings-secret-at-least-32-characters", AUTH_EMAIL_ALLOWLIST: "owner@example.invalid",
  MAIL_FROM_EMAIL: "login@example.invalid", MAIL_DELIVERY: "mailpit", MAILPIT_SMTP_HOST: "127.0.0.1", MAILPIT_SMTP_PORT: "1025",
};
const config = parseServerConfig(environment);
const links: string[] = [];
const authOptions = createAuthOptions(config, database, async (_email, url) => { links.push(url); });
state.auth = betterAuth({ ...authOptions, session: { ...authOptions.session, deferSessionRefresh: true } });
state.config = config;
beforeEach(async () => {
  await pool.query('TRUNCATE "envelope", "folder", "card", "session", "account", "user", "verification", "rate_limit" CASCADE');
  state.headers = new Headers(); state.config = config; links.length = 0;
});
afterAll(async () => { await pool.end(); });
async function signIn() {
  const auth = state.auth as ReturnType<typeof betterAuth>;
  expect((await auth.handler(new Request("http://localhost:3000/api/auth/sign-in/magic-link", {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-forwarded-for": "192.0.2.80" },
    body: JSON.stringify({ email: "owner@example.invalid", callbackURL: "/" }),
  }))).status).toBe(200);
  const response = await auth.handler(new Request(links[0]));
  const cookie = response.headers.getSetCookie().find((entry) => entry.startsWith("better-auth.session_token="));
  expect(cookie).toBeTruthy();
  state.headers = new Headers({ cookie: cookie!.split(";")[0], origin: "http://localhost:3000" });
}
async function snapshot(budgetOnly = false) {
  const tables = budgetOnly ? ['folder', 'envelope', 'card', 'run', 'run_row'] : ['folder', 'envelope', 'card', 'run', 'run_row', 'user', 'session', 'account', 'verification', 'rate_limit', 'budget_account', 'tag', 'ledger_transaction', 'import_batch', 'change_log'];
  return Promise.all([...tables.map((name) => `select * from "${name}" order by id`), "select * from category_tag order by envelope_id, tag_id", "select * from transaction_line order by transaction_id, position"].map(async (query) => (await pool.query(query)).rows));
}
async function unchanged(action: () => Promise<unknown>, expected: unknown, budgetOnly = false) {
  const before = await snapshot(budgetOnly);
  expect(await action()).toEqual(expected);
  expect(await snapshot(budgetOnly)).toEqual(before);
}
async function seed() {
  expect(await addFolder({ name: "Home", parentFolderId: null })).toEqual({ ok: true, id: expect.any(String) });
  const [home] = (await getBudgetTree())!.folders;
  expect(await addFolder({ name: "Food", parentFolderId: home.id })).toEqual({ ok: true, id: expect.any(String) });
  const food = (await getBudgetTree())!.folders.find((row) => row.name === "Food")!;
  expect(await addEnvelope({ name: "Groceries", folderId: food.id })).toEqual({ ok: true, id: expect.any(String) });
  const [groceries] = (await getBudgetTree())!.envelopes;
  expect(await addCard({ name: "Example", format: "amex" })).toEqual({ ok: true });
  const [card] = (await getCards())!;
  return { home, food, groceries, card };
}

describe.sequential("authenticated settings operations", () => {
  it("trims names on add and rename for each entity", async () => {
    await signIn();
    expect(await addFolder({ name: " Home ", parentFolderId: null })).toEqual({ ok: true, id: expect.any(String) });
    expect(await addEnvelope({ name: " Groceries ", folderId: null })).toEqual({ ok: true, id: expect.any(String) });
    expect(await addCard({ name: " Example ", format: "amex" })).toEqual({ ok: true });
    const tree = (await getBudgetTree())!; const [card] = (await getCards())!;
    expect(tree.folders[0].name).toBe("Home"); expect(tree.envelopes[0].name).toBe("Groceries"); expect(card.name).toBe("Example");
    await editFolder(tree.folders[0].id, { name: " House ", parentFolderId: null });
    await editEnvelope(tree.envelopes[0].id, { name: " Food ", folderId: null });
    await editCard(card.id, { name: " Sample ", format: "chase" });
    expect((await getBudgetTree())!.folders[0].name).toBe("House"); expect((await getBudgetTree())!.envelopes[0].name).toBe("Food"); expect((await getCards())![0]).toMatchObject({ name: "Sample", format: "chase" });
  });

  it.each(["", "   ", "x".repeat(101)])("rejects invalid names without changing any table: %j", async (name) => {
    await signIn(); const { home, groceries, card } = await seed();
    const error = { error: name.length > 100 ? "Use 100 characters or fewer." : "Enter a name." };
    for (const operation of [
      () => addFolder({ name, parentFolderId: null }), () => editFolder(home.id, { name, parentFolderId: null }),
      () => addEnvelope({ name, folderId: null }), () => editEnvelope(groceries.id, { name, folderId: null }),
      () => addCard({ name, format: "chase" }), () => editCard(card.id, { name, format: "amex" }),
    ]) await unchanged(operation, error);
  });

  it.each([null, "nested"])("rejects duplicate add, rename and move names at %s without changing tables", async (place) => {
    await signIn(); const { home, food, groceries, card } = await seed();
    const parent = place ? home.id : null;
    expect(await addFolder({ name: "Other", parentFolderId: parent })).toEqual({ ok: true, id: expect.any(String) });
    expect(await addEnvelope({ name: "Other", folderId: parent })).toEqual({ ok: true, id: expect.any(String) });
    const folderError = { error: "A folder with that name is already in this folder." };
    const envelopeError = { error: "A category with that name is already in this folder." };
    await unchanged(() => addFolder({ name: "oTHER", parentFolderId: parent }), folderError);
    await unchanged(() => editFolder(food.id, { name: "oTHER", parentFolderId: parent }), folderError);
    await unchanged(() => addEnvelope({ name: "oTHER", folderId: parent }), envelopeError);
    await unchanged(() => editEnvelope(groceries.id, { name: "oTHER", folderId: parent }), envelopeError);
    const cardError = { error: "A card with that name already exists." };
    await unchanged(() => addCard({ name: "eXAMPLE", format: "chase" }), cardError);
    await addCard({ name: "Second", format: "chase" });
    const second = (await getCards())!.find((row) => row.id !== card.id)!;
    await unchanged(() => editCard(second.id, { name: "eXAMPLE", format: "amex" }), cardError);
  });

  it.each([["Ꟑ", "ꟑ"], ["𐕰", "𐖗"]])("rejects the newer Unicode case pair %s/%s through the exported operations", async (upper, lower) => {
    await signIn();
    expect(await addFolder({ name: upper, parentFolderId: null })).toEqual({ ok: true, id: expect.any(String) });
    await unchanged(() => addFolder({ name: lower, parentFolderId: null }), { error: "A folder with that name is already in this folder." });
    expect(await addEnvelope({ name: upper, folderId: null })).toEqual({ ok: true, id: expect.any(String) });
    await unchanged(() => addEnvelope({ name: lower, folderId: null }), { error: "A category with that name is already in this folder." });
    expect(await addCard({ name: upper, format: "amex" })).toEqual({ ok: true });
    await unchanged(() => addCard({ name: lower, format: "chase" }), { error: "A card with that name already exists." });
  });

  it("refuses moves into a folder already holding the same folder or category name", async () => {
    await signIn(); const { home, food, groceries } = await seed();
    await addFolder({ name: "Food", parentFolderId: null });
    await addEnvelope({ name: "Groceries", folderId: home.id });
    await unchanged(() => editFolder(food.id, { name: "Food", parentFolderId: null }), { error: "A folder with that name is already in this folder." });
    await unchanged(() => editEnvelope(groceries.id, { name: "Groceries", folderId: home.id }), { error: "A category with that name is already in this folder." });
  });

  it("refuses moving a folder into a different occupied non-root parent without changing any table", async () => {
    await signIn(); const { home, food } = await seed();
    expect(await addFolder({ name: "Business", parentFolderId: null })).toEqual({ ok: true, id: expect.any(String) });
    const business = (await getBudgetTree())!.folders.find((row) => row.name === "Business")!;
    expect(business.id).not.toBe(home.id);
    expect(await addFolder({ name: "Food", parentFolderId: business.id })).toEqual({ ok: true, id: expect.any(String) });
    await unchanged(() => editFolder(food.id, { name: "Food", parentFolderId: business.id }), { error: "A folder with that name is already in this folder." });
  });

  it("refuses nonempty deletion and self/descendant moves without changing tables", async () => {
    await signIn(); const { home, food } = await seed();
    for (const id of [home.id, food.id]) await unchanged(() => deleteFolder(id), { error: "This folder isn't empty. Move or delete what's in it first." });
    for (const parentFolderId of [home.id, food.id]) await unchanged(() => editFolder(home.id, { name: "Home", parentFolderId }), { error: "A folder can't move into itself or a folder inside it." });
  });

  it("moves folders with contents, moves categories between folders and root, and deletes each kind", async () => {
    await signIn(); const { home, food, groceries, card } = await seed();
    await addFolder({ name: "Business", parentFolderId: null });
    const business = (await getBudgetTree())!.folders.find((row) => row.name === "Business")!;
    await addFolder({ name: "Archive", parentFolderId: food.id });
    const archive = (await getBudgetTree())!.folders.find((row) => row.name === "Archive")!;
    expect(await editFolder(food.id, { name: "Food", parentFolderId: business.id })).toEqual({ ok: true });
    expect((await getBudgetTree())!.envelopes).toEqual([groceries]);
    expect((await getBudgetTree())!.folders.find((row) => row.id === archive.id)).toEqual(archive);
    expect(envelopePath(groceries, (await getBudgetTree())!.folders)).toBe("Business › Food › Groceries");
    expect((await getBudgetTree())!.folders.find((row) => row.id === food.id)!.parentFolderId).toBe(business.id);
    expect(await editEnvelope(groceries.id, { name: "Groceries", folderId: home.id })).toEqual({ ok: true });
    expect((await getBudgetTree())!.envelopes[0].folderId).toBe(home.id);
    expect(await editEnvelope(groceries.id, { name: "Groceries", folderId: null })).toEqual({ ok: true });
    expect((await getBudgetTree())!.envelopes[0].folderId).toBeNull();
    expect(await deleteFolder(archive.id)).toEqual({ ok: true });
    expect(await deleteFolder(food.id)).toEqual({ ok: true });
    expect(await deleteEnvelope(groceries.id)).toEqual({ ok: true });
    expect(await editCard(card.id, { name: "Changed", format: "chase" })).toEqual({ ok: true });
    expect((await getCards())![0]).toMatchObject({ name: "Changed", format: "chase" });
    expect(await deleteCard(card.id)).toEqual({ ok: true });
    expect((await getBudgetTree())!.folders.some((row) => row.id === food.id)).toBe(false);
    expect((await getBudgetTree())!.envelopes).toEqual([]); expect(await getCards()).toEqual([]);
  });

  it("refuses deleting a category used by a run row without changing any table", async () => {
    await signIn(); const { groceries, card } = await seed();
    await database.insert(schema.run).values({ id: "run", cardId: card.id, balanceCents: 124018 });
    await database.insert(schema.runRow).values({ id: "row", runId: "run", position: 1, date: "2026-11-14", description: "Synthetic groceries", amountCents: 6420, envelopeId: groceries.id });
    await unchanged(() => deleteEnvelope(groceries.id), { error: "This category is used in a card's latest run and can't be deleted." });
  });

  it("deleting a card cascades to its run and rows while preserving another card's run", async () => {
    await signIn(); const { card } = await seed();
    await addCard({ name: "Other", format: "chase" });
    const other = (await getCards())!.find((row) => row.id !== card.id)!;
    await database.insert(schema.run).values([{ id: "run", cardId: card.id, balanceCents: 6420 }, { id: "other-run", cardId: other.id, balanceCents: 1200 }]);
    await database.insert(schema.runRow).values([
      { id: "row", runId: "run", position: 1, date: "2026-11-14", description: "Synthetic groceries", amountCents: 6420 },
      { id: "other-row", runId: "other-run", position: 1, date: "2026-11-15", description: "Synthetic merchant", amountCents: 1200 },
    ]);
    expect(await deleteCard(card.id)).toEqual({ ok: true });
    expect((await getCards())!.map((row) => row.id)).toEqual([other.id]);
    expect((await database.select().from(schema.run)).map((row) => row.id)).toEqual(["other-run"]);
    expect((await database.select().from(schema.runRow)).map((row) => row.id)).toEqual(["other-row"]);
  });

  it("serializes opposing concurrent moves so they cannot form a cycle", async () => {
    await signIn(); await addFolder({ name: "A", parentFolderId: null }); await addFolder({ name: "B", parentFolderId: null });
    const [a, b] = (await getBudgetTree())!.folders;
    const results = await Promise.all([editFolder(a.id, { name: a.name, parentFolderId: b.id }), editFolder(b.id, { name: b.name, parentFolderId: a.id })]);
    expect(results).toContainEqual({ ok: true });
    expect(results).toContainEqual({ error: "A folder can't move into itself or a folder inside it." });
    expect((await getBudgetTree())!.folders.filter((row) => row.parentFolderId === null)).toHaveLength(1);
  });

  it("does not refresh an aged session when rejecting a mutation", async () => {
    await signIn();
    await pool.query(`update "session" set expires_at = now() + interval '1 day'`);
    await unchanged(() => addCard({ name: "", format: "amex" }), { error: "Enter a name." });
  });

  it.each(["anonymous", "invalid", "expired", "removed"])("returns no data and changes nothing for every operation with a %s session", async (mode) => {
    await signIn(); const { home, food, groceries, card } = await seed();
    await ledger.addTag({ name: "Example tag" });
    const [tag] = (await ledger.getTags())!;
    await ledger.addAccount({ name: "Example account", kind: "cash", tagId: tag.id });
    const [account] = (await ledger.getAccounts())!;
    const input = { accountId: account.id, kind: "income" as const, date: "2026-12-21", payee: "Example", amountCents: 100,
      lines: [{ envelopeId: groceries.id, amountCents: 100 }], source: "manual" };
    const result = await ledger.saveBatch([input]);
    if (!result || !("batchId" in result)) throw new Error("Expected batch");
    const { batchId, transactionIds: [transactionId] } = result;
    if (mode === "anonymous") state.headers = new Headers();
    if (mode === "invalid") state.headers = new Headers({ cookie: "better-auth.session_token=invalid" });
    if (mode === "expired") await pool.query('update "session" set expires_at = now() - interval \'1 day\'');
    if (mode === "removed") state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
    for (const operation of [
      () => getBudgetTree(), () => getCards(),
      () => ledger.getAccounts(), () => ledger.getTags(), () => ledger.getCategoryTags(), () => ledger.getCardDefaults(card.id),
      () => ledger.addAccount({ name: "Other", kind: "checking" }), () => ledger.editAccount(account.id, { name: "Changed", kind: "cash" }),
      () => ledger.deleteAccount(account.id), () => ledger.addTag({ name: "New tag" }), () => ledger.editTag(tag.id, { name: "Changed" }),
      () => ledger.deleteTag(tag.id), () => ledger.setAccountTag(account.id, null), () => ledger.setCategoryTag(groceries.id, tag.id, true),
      () => ledger.setCardDefaults(card.id, { accountId: account.id, tagId: tag.id }),
      () => ledger.getBalances(), () => ledger.getTransactions(), () => ledger.getTransaction(transactionId), () => ledger.getBatches(), () => ledger.getBatch(batchId), () => ledger.getChangeLog(),
      () => ledger.addTransaction(input), () => ledger.editTransaction(transactionId, input), () => ledger.deleteTransaction(transactionId),
      () => ledger.saveBatch([input]), () => ledger.undoBatch(batchId),
      () => addFolder({ name: "New", parentFolderId: null }), () => editFolder(food.id, { name: "Changed", parentFolderId: null }), () => deleteFolder(home.id),
      () => addEnvelope({ name: "New", folderId: null }), () => editEnvelope(groceries.id, { name: "Changed", folderId: home.id }), () => deleteEnvelope(groceries.id),
      () => addCard({ name: "New", format: "chase" }), () => editCard(card.id, { name: "Changed", format: "chase" }), () => deleteCard(card.id),
    ]) await unchanged(operation, null);
  });
});

it("writes Settings records for the authenticated user", async () => {
  await signIn();
  await seed();
  await ledger.addAccount({ name: "Example", kind: "cash" });
  await ledger.addTag({ name: "Example" });
  const owner = (await pool.query('select id from "user" where email = $1', ["owner@example.invalid"])).rows;
  for (const table of ["folder", "envelope", "card", "budget_account", "tag"]) {
    expect((await pool.query(`select distinct user_id as id from ${table}`)).rows).toEqual(owner);
  }
});

it("audits Settings folder and category adds, edits and deletes with persisted values", async () => {
  await signIn();
  const { home, food, groceries } = await seed();
  await editFolder(food.id, { name: "Pantry", parentFolderId: null });
  await editEnvelope(groceries.id, { name: "Market", folderId: home.id });
  await deleteEnvelope(groceries.id);
  await deleteFolder(food.id);
  const logs = await database.select().from(schema.changeLog);
  const userId = (await database.select().from(schema.user))[0].id;
  for (const [entity, id, beforeName, afterName] of [
    ["folder", food.id, "Food", "Pantry"],
    ["envelope", groceries.id, "Groceries", "Market"],
  ]) {
    expect(logs.filter(log => log.entityId === id)).toEqual(expect.arrayContaining([
      expect.objectContaining({ entity, actorKind: "user", actorId: userId, before: null, after: expect.objectContaining({ id, name: beforeName }) }),
      expect.objectContaining({ entity, actorKind: "user", actorId: userId, before: expect.objectContaining({ id, name: beforeName }), after: expect.objectContaining({ id, name: afterName }) }),
      expect.objectContaining({ entity, actorKind: "user", actorId: userId, before: expect.objectContaining({ id, name: afterName }), after: null }),
    ]));
    expect(logs.filter(log => log.entityId === id)).toHaveLength(3);
  }
});

it("rolls back a folder addition and category edit when the audit insert fails", async () => {
  await signIn();
  const { groceries } = await seed();
  const before = await snapshot();
  await pool.query(`create function fail_budget_log() returns trigger language plpgsql as $$begin raise exception 'test failure'; end;$$;
    create trigger fail_budget_log before insert on change_log for each row execute function fail_budget_log()`);
  try {
    await expect(addFolder({ name: "Failed", parentFolderId: null })).rejects.toThrow("Unable to update settings.");
    await expect(editEnvelope(groceries.id, { name: "Failed", folderId: null })).rejects.toThrow("Unable to update settings.");
    expect(await snapshot()).toEqual(before);
  } finally {
    await pool.query("drop trigger fail_budget_log on change_log; drop function fail_budget_log()");
  }
});

it("retains Settings deletion behavior for a legacy foreign tag link", async () => {
  await signIn();
  const { groceries } = await seed();
  const [owner] = await database.select().from(schema.user);
  await database.insert(schema.user).values({ id: "other", name: "Example other", email: "other@example.invalid" });
  await database.insert(schema.tag).values({ id: "foreign-tag", name: "Example foreign tag", userId: "other" });
  await database.insert(schema.categoryTag).values({ envelopeId: groceries.id, tagId: "foreign-tag" });
  expect(await deleteEnvelope(groceries.id)).toEqual({ ok: true });
  expect(await database.select().from(schema.categoryTag)).toEqual([]);
  expect(await database.select().from(schema.changeLog)).toContainEqual(expect.objectContaining({
    userId: "other", actorKind: "user", actorId: owner.id, entity: "category_tag", before: { envelopeId: groceries.id, tagId: "foreign-tag" }, after: null,
  }));
});
