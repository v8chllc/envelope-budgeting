import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import * as schema from "../db/schema";
import * as budget from "./budget-operations-db";
import * as rules from "./category-rules-db";
import * as runs from "./run-operations-db";
import * as ledger from "./ledger-operations-db";

vi.mock("server-only", () => ({}));
vi.mock("./database", () => ({ getDatabase: () => database }));
const pool = new Pool({ connectionString: localTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
const database = drizzle(pool, { schema });
const csv = "Date,Description,Amount\n11/01/2026,Example shop,12.50";
const missing = "absent";

beforeEach(async () => {
  await pool.query('TRUNCATE "user", "folder", "card" CASCADE');
  await pool.query(`insert into "user" (id, name, email) values
    ('a', 'Example A', 'a@example.invalid'), ('b', 'Example B', 'b@example.invalid')`);
});
afterAll(async () => { await pool.end(); });

async function seed(owner: string, remember = true) {
  expect(await budget.addFolder(owner, { name: "Food", parentFolderId: null })).toEqual({ ok: true, id: expect.any(String) });
  const [folder] = (await budget.getBudgetTree(owner)).folders;
  expect(await budget.addEnvelope(owner, { name: "Groceries", folderId: folder.id })).toEqual({ ok: true, id: expect.any(String) });
  const [category] = (await budget.getBudgetTree(owner)).envelopes;
  expect(await budget.addCard(owner, { name: "Example", format: "amex" })).toEqual({ ok: true });
  const [card] = await budget.getCards(owner);
  expect(await runs.loadRun(owner, card.id, csv, 1250)).toEqual({ ok: true });
  const snapshot = await runs.getReconcile(owner, card.id);
  if (snapshot.kind !== "run") throw new Error("Missing run");
  const [row] = snapshot.rows;
  expect(await runs.setRowOpen(owner, card.id, row.id, true)).toEqual({ ok: true });
  if (remember) expect(await runs.setRowEnvelope(owner, card.id, row.id, category.id, true)).toEqual({ ok: true });
  expect(await rules.addNote(owner, { text: "Example shop", amount: "12.50", date: "2026-11-01", envelopeId: category.id })).toEqual({ ok: true });
  const [note] = (await rules.getNotes(owner)).rows;
  const [mapping] = (await rules.getMappings(owner)).rows;
  return { folder, category, card, row, run: snapshot.run, note, mapping };
}

async function snapshot() {
  const tables = ["folder", "envelope", "card", "payee_mapping", "transaction_note", "run", "run_row", "category_tag", "ledger_transaction", "transaction_line", "change_log"];
  return Promise.all(tables.map(async (table) => (await pool.query(`select * from "${table}" order by 1, 2`)).rows));
}
async function refused(call: (id: string) => Promise<unknown>, id: string) {
  const before = await snapshot();
  const expected = await call(missing);
  expect(await call(id)).toEqual(expected);
  expect(await snapshot()).toEqual(before);
}

it("AC-1: lists only the caller's budget records, runs and category choices", async () => {
  const a = await seed("a");
  const b = await seed("b");
  for (const [owner, own] of [["a", a], ["b", b]] as const) {
    expect(await budget.getBudgetTree(owner)).toEqual({ folders: [own.folder], envelopes: [own.category] });
    expect(await budget.getCards(owner)).toEqual([own.card]);
    expect(await runs.getCardsHome(owner)).toMatchObject([{ id: own.card.id }]);
    const mappings = await rules.getMappings(owner);
    const notes = await rules.getNotes(owner);
    expect(mappings.rows).toEqual([own.mapping]);
    expect(notes.rows).toEqual([own.note]);
    for (const categories of [mappings.categories, notes.categories]) {
      expect(categories.map(c => c.id)).toEqual([own.category.id]);
    }
    for (const view of [await runs.getCategorize(owner, own.card.id), await runs.getSplit(owner, own.card.id)]) {
      expect(view.kind).toBe("run");
      if (view.kind !== "run") throw new Error("Missing run");
      expect(view.categories.map(c => c.id)).toEqual([own.category.id]);
    }
  }
});

it("AC-2: foreign budget edits and deletes match missing ids and preserve rows and owners", async () => {
  const a = await seed("a");
  const b = await seed("b");
  await refused(id => budget.editFolder("a", id, { name: "Changed", parentFolderId: null }), b.folder.id);
  await refused(id => budget.deleteFolder("a", id), b.folder.id);
  await refused(id => budget.editEnvelope("a", id, { name: "Changed", folderId: a.folder.id }), b.category.id);
  await refused(id => budget.deleteEnvelope("a", id), b.category.id);
  await refused(id => budget.editCard("a", id, { name: "Changed", format: "chase" }), b.card.id);
  await refused(id => budget.deleteCard("a", id), b.card.id);
  await refused(id => rules.editMapping("a", id, { text: "Changed", envelopeId: a.category.id }), b.mapping.id);
  await refused(id => rules.deleteMapping("a", id), b.mapping.id);
  await refused(id => rules.editNote("a", id, { text: "Changed", amount: "1.00", date: "2026-11-01", envelopeId: a.category.id }), b.note.id);
  await refused(id => rules.deleteNote("a", id), b.note.id);
});

it("AC-3: foreign card run operations match missing cards without changing runs or rows", async () => {
  const a = await seed("a");
  const b = await seed("b");
  for (const call of [
    (id: string) => runs.loadRun("a", id, csv, 1250),
    (id: string) => runs.getReconcile("a", id),
    (id: string) => runs.resetRun("a", id, b.run.id),
    (id: string) => runs.setRowOpen("a", id, b.row.id, false),
    (id: string) => runs.updateRunBalance("a", id, "22.00", b.run.id),
    (id: string) => runs.getCategorize("a", id),
    (id: string) => runs.getSplit("a", id),
    (id: string) => runs.setRowEnvelope("a", id, b.row.id, a.category.id, true),
    (id: string) => runs.setRowsEnvelope("a", id, [b.row.id], a.category.id, true),
    (id: string) => runs.markRunDone("a", id, b.run.id),
  ]) await refused(call, b.card.id);
});

it("AC-4: foreign parent and category references match missing ids and save nothing", async () => {
  const a = await seed("a");
  const b = await seed("b");
  await refused(id => budget.addFolder("a", { name: "New", parentFolderId: id }), b.folder.id);
  await refused(id => budget.editFolder("a", a.folder.id, { name: "Changed", parentFolderId: id }), b.folder.id);
  await refused(id => budget.addEnvelope("a", { name: "New", folderId: id }), b.folder.id);
  await refused(id => budget.editEnvelope("a", a.category.id, { name: "Changed", folderId: id }), b.folder.id);
  const note = { text: "Changed", amount: "1.00", date: "2026-11-01" };
  await refused(id => rules.addNote("a", { ...note, envelopeId: id }), b.category.id);
  await refused(id => rules.editNote("a", a.note.id, { ...note, envelopeId: id }), b.category.id);
  await refused(id => rules.editMapping("a", a.mapping.id, { text: "Changed", envelopeId: id }), b.category.id);
  await refused(id => runs.setRowEnvelope("a", a.card.id, a.row.id, id, true), b.category.id);
  await refused(id => runs.setRowsEnvelope("a", a.card.id, [a.row.id], id, true), b.category.id);
});

async function ledgerSetup(owner: string) {
  expect(await ledger.addAccount(owner, { name: "Bank", kind: "checking" })).toEqual({ ok: true });
  expect(await ledger.addTag(owner, { name: "Tag" })).toEqual({ ok: true });
  return { account: (await ledger.getAccounts(owner))[0], tag: (await ledger.getTags(owner))[0] };
}

function transaction(accountId: string, envelopeId: string, amountCents: number) {
  return { accountId, kind: "income" as const, date: "2026-11-01", source: "manual", payee: "Example", amountCents, lines: [{ envelopeId, amountCents }] };
}

it("AC-5: all ledger actors refuse foreign categories and card references", async () => {
  await seed("a");
  const b = await seed("b");
  const { account, tag } = await ledgerSetup("a");
  for (const actor of [{ kind: "user", id: "a" }, { kind: "mcp", id: "synthetic-key" }] as const) {
    await refused(id => ledger.addTransaction("a", transaction(account.id, id, 150), actor), b.category.id);
    await refused(id => ledger.setCategoryTag("a", id, tag.id, true, actor), b.category.id);
    await refused(id => ledger.setCardDefaults("a", id, { accountId: account.id, tagId: tag.id }, actor), b.card.id);
  }
  await refused(id => ledger.getCardDefaults("a", id), b.card.id);
});

it("AC-6: balances include only the caller's category and amounts", async () => {
  const a = await seed("a");
  const b = await seed("b");
  for (const [owner, own, amount] of [["a", a, 150], ["b", b, 923]] as const) {
    const { account } = await ledgerSetup(owner);
    expect(await ledger.addTransaction(owner, transaction(account.id, own.category.id, amount))).toMatchObject({ ok: true });
  }
  expect((await ledger.getBalances("a")).categories).toEqual([{ envelopeId: a.category.id, balanceCents: 150 }]);
  expect((await ledger.getBalances("b")).categories).toEqual([{ envelopeId: b.category.id, balanceCents: 923 }]);
});

it("AC-7: importing and remembering ignore the other owner's matching rules", async () => {
  const b = await seed("b");
  const a = await seed("a", false);
  expect(a.row.envelopeId).toBeNull();
  expect(await runs.setRowEnvelope("a", a.card.id, a.row.id, a.category.id, true)).toEqual({ ok: true });
  expect((await rules.getMappings("a")).rows).toMatchObject([{ text: "Example shop", envelopeId: a.category.id }]);
  expect((await rules.getMappings("b")).rows).toEqual([b.mapping]);
  expect((await rules.getNotes("b")).rows).toEqual([b.note]);
});

it("legacy rules that point to foreign categories do not assign them during import", async () => {
  const a = await seed("a");
  const b = await seed("b");
  await pool.query("update payee_mapping set envelope_id = $1 where user_id = 'a'", [b.category.id]);
  await pool.query("update transaction_note set envelope_id = $1 where user_id = 'a'", [b.category.id]);
  expect(await runs.loadRun("a", a.card.id, csv, 1250)).toEqual({ ok: true });
  const loaded = await runs.getReconcile("a", a.card.id);
  if (loaded.kind !== "run") throw new Error("Missing run");
  expect(loaded.rows[0]).toMatchObject({ envelopeId: null, categorySource: null });
});

it("legacy foreign category assignments remain uncategorized until corrected", async () => {
  const a = await seed("a");
  const b = await seed("b");
  await pool.query("update run_row set envelope_id = $1 where id = $2", [b.category.id, a.row.id]);
  expect(await runs.getCardsHome("a")).toMatchObject([{ run: { step: "Categorize" } }]);
  const categorize = await runs.getCategorize("a", a.card.id);
  expect(categorize).toMatchObject({ run: { step: "Categorize" }, rows: [{ envelopeId: null, categorySource: null }] });
  expect(await runs.getSplit("a", a.card.id)).toMatchObject({ run: { step: "Categorize" } });
  expect(await runs.markRunDone("a", a.card.id, a.run.id)).toEqual({ error: { kind: "conflict" } });
  expect(await runs.setRowEnvelope("a", a.card.id, a.row.id, a.category.id)).toEqual({ ok: true });
  expect(await runs.getSplit("a", a.card.id)).toMatchObject({ run: { step: "Split ready" }, totalCents: 1250 });
  expect(await runs.markRunDone("a", a.card.id, a.run.id)).toEqual({ ok: true });
});

it.each(["category", "folder"] as const)("legacy foreign %s parent is a root boundary in every owner tree projection", async (kind) => {
  const a = await seed("a");
  const b = await seed("b");
  if (kind === "category") {
    await pool.query("update envelope set folder_id = $1 where id = $2", [b.folder.id, a.category.id]);
  } else {
    await pool.query("update folder set parent_folder_id = $1 where id = $2", [b.folder.id, a.folder.id]);
  }
  const before = await snapshot();
  expect(await budget.getBudgetTree("a")).toEqual({
    folders: [a.folder],
    envelopes: [{ ...a.category, folderId: kind === "category" ? null : a.folder.id }],
  });
  const path = kind === "category" ? "Groceries" : "Food › Groceries";
  for (const view of [await rules.getMappings("a"), await rules.getNotes("a")]) {
    expect(view.categories).toEqual([{ id: a.category.id, path }]);
  }
  expect(await runs.getCardsHome("a")).toMatchObject([{ run: { step: "Split ready" } }]);
  expect(await runs.getCategorize("a", a.card.id)).toMatchObject({
    run: { step: "Split ready" },
    categories: [{ id: a.category.id, path, folderId: kind === "category" ? null : a.folder.id, group: kind === "category" ? null : "Food" }],
  });
  expect(await runs.getSplit("a", a.card.id)).toMatchObject({
    run: { step: "Split ready" },
    categories: [{ id: a.category.id, path, amountCents: 1250 }],
    totalCents: 1250,
  });
  expect(await snapshot()).toEqual(before);
  expect(await runs.markRunDone("a", a.card.id, a.run.id)).toEqual({ ok: true });
  expect(await runs.getSplit("a", a.card.id)).toMatchObject({ run: { step: "Done" }, totalCents: 1250 });
});
