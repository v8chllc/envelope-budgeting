import { betterAuth } from "better-auth";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../../tests/support/local-test-db";
import * as schema from "../../db/schema";
import { createAuthOptions } from "../../server/auth-options";
import { createMcpKey } from "../../server/mcp-keys-db";
import { parseServerConfig } from "../../server/config";

const state = vi.hoisted(() => ({ auth: undefined as unknown, config: undefined as unknown, headers: new Headers() }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/database", () => ({ getDatabase: () => database }));
vi.mock("@/server/auth", () => ({ getAuth: () => state.auth, getSettingsAuth: () => state.auth }));
vi.mock("@/server/env", () => ({ getServerConfig: () => state.config }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error("REDIRECT " + url); }, useRouter: () => ({ refresh: () => {} }) }));
import HomePage from "../page";
import SignInPage from "../sign-in/page";
import SettingsPage from "./page";
import CategoriesPage from "./categories/page";
import CardsPage from "./cards/page";
import MappingsPage from "./mappings/page";
import NotesPage from "./notes/page";
import ClaudePage from "./claude/page";
import BudgetSettingsPage from "./budget/page";
import FillPage from "../fill/page";
import { saveFillAction, saveFillTargetAction, saveFillsPerMonthAction } from "@/server/fill-operations";
import { getFills, getFillsPerMonth } from "@/server/fill-operations-db";
import { getCategoryTargets } from "@/server/target-operations-db";
import * as ledger from "@/server/ledger-operations-db";
import { addNote, deleteMapping, deleteNote, editMapping, editNote, getMappings, getNotes } from "@/server/category-rules";
import { loadRun, setRowOpen, setRowEnvelope } from "@/server/run-operations";
import { addCard, addEnvelope, addFolder, deleteEnvelope, getBudgetTree, getCards } from "@/server/budget-operations";

const databaseUrl = localTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const pool = new Pool({ connectionString: databaseUrl });
const database = drizzle(pool, { schema });
const environment = {
  NODE_ENV: "test", DATABASE_URL: databaseUrl, BETTER_AUTH_URL: "http://localhost:3000",
  BETTER_AUTH_SECRET: "synthetic-page-integration-secret-at-least-32-characters", AUTH_EMAIL_ALLOWLIST: "owner@example.invalid",
  MAIL_FROM_EMAIL: "login@example.invalid", MAIL_DELIVERY: "mailpit", MAILPIT_SMTP_HOST: "127.0.0.1", MAILPIT_SMTP_PORT: "1025",
};
const config = parseServerConfig(environment);
const links: string[] = [];
const auth = betterAuth(createAuthOptions(config, database, async (_email, url) => { links.push(url); }));
state.auth = auth;
state.config = config;
beforeEach(async () => {
  await pool.query('TRUNCATE "envelope", "folder", "card", "session", "account", "user", "verification", "rate_limit" CASCADE');
  state.headers = new Headers(); state.config = config; links.length = 0;
});
afterAll(async () => { await pool.end(); });
async function signIn(withKey = true) {
  const request = new Request("http://localhost:3000/api/auth/sign-in/magic-link", {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-forwarded-for": "192.0.2.70" },
    body: JSON.stringify({ email: "owner@example.invalid", callbackURL: "/" }),
  });
  expect((await auth.handler(request)).status).toBe(200);
  const response = await auth.handler(new Request(links[0]));
  const cookie = response.headers.getSetCookie().find((entry) => entry.startsWith("better-auth.session_token="));
  expect(cookie).toBeTruthy();
  state.headers = new Headers({ cookie: cookie!.split(";")[0], origin: "http://localhost:3000" });
  if (withKey) {
    const session = await auth.api.getSession({ headers: state.headers });
    if (!session || !await createMcpKey(session.user.id)) throw new Error("Unable to provision test credential");
  }
}
describe.sequential("Settings exported page paths", () => {
  it.each(["anonymous", "invalid", "expired", "removed"])("gates every Settings page for a %s session", async (mode) => {
    if (mode === "expired" || mode === "removed") await signIn();
    if (mode === "invalid") state.headers = new Headers({ cookie: "better-auth.session_token=invalid" });
    if (mode === "expired") await pool.query('update "session" set expires_at = now() - interval \'1 day\'');
    if (mode === "removed") state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
    for (const page of [SettingsPage, CategoriesPage, CardsPage, MappingsPage, NotesPage, ClaudePage, BudgetSettingsPage, FillPage]) await expect(page()).rejects.toThrow(/^REDIRECT \/sign-in$/);
    await pool.query(`insert into "user" (id, name, email) values ('fixture-owner', 'Fixture', 'fixture@example.invalid')`);
    await database.insert(schema.envelope).values({ userId: "fixture-owner", id: "category", name: "Example" });
    await database.insert(schema.payeeMapping).values({ userId: "fixture-owner", id: "mapping", text: "Synthetic payee", envelopeId: "category" });
    await database.insert(schema.transactionNote).values({ userId: "fixture-owner", id: "note", text: "Synthetic payee", envelopeId: "category", amountCents: 1000, date: "2026-11-13" });
    const beforeMappings = await database.select().from(schema.payeeMapping);
    const beforeNotes = await database.select().from(schema.transactionNote);
    const input = { text: "Changed", envelopeId: "category", amount: "1.00", date: "2026-12-01" };
    expect(await getMappings()).toBeNull();
    expect(await getNotes()).toBeNull();
    expect(await editMapping("mapping", input)).toBeNull();
    expect(await deleteMapping("mapping")).toBeNull();
    expect(await addNote(input)).toBeNull();
    expect(await editNote("note", input)).toBeNull();
    expect(await deleteNote("note")).toBeNull();
    expect(await database.select().from(schema.payeeMapping)).toEqual(beforeMappings);
    expect(await database.select().from(schema.transactionNote)).toEqual(beforeNotes);
  });
  it("redirects authenticated Settings root to Categories and renders operation-created data on both pages", async () => {
    await signIn();
    await expect(SettingsPage()).rejects.toThrow(/^REDIRECT \/settings\/categories$/);
    expect(await addFolder({ name: "Food", parentFolderId: null })).toEqual({ ok: true, id: expect.any(String) });
    const [food] = (await getBudgetTree())!.folders;
    expect(await addEnvelope({ name: "Groceries", folderId: food.id })).toEqual({ ok: true, id: expect.any(String) });
    expect(await addCard({ name: "Example card", format: "amex" })).toEqual({ ok: true });
    const categories = renderToStaticMarkup(await CategoriesPage());
    expect(categories).toContain("Food"); expect(categories).toContain("Groceries");
    expect(categories).toContain('data-depth="1"');
    const cards = renderToStaticMarkup(await CardsPage());
    expect(cards).toContain("Example card"); expect(cards).toContain("American Express");
    for (const html of [categories, cards, renderToStaticMarkup(await HomePage())]) {
      expect(html).toContain('aria-label="Main navigation"');
      expect(html).toMatch(/href="\/settings\/categories"[^>]*>Settings<\/a>/);
      expect(html).toMatch(/href="\/cards"[^>]*>Cards<\/a>/);
      expect(html).toContain("Sign out");
    }
    const home = renderToStaticMarkup(await HomePage());
    expect(home).toMatch(/<h1[^>]*>Budget<\/h1>/);
    expect(home).not.toContain("Signed in as");
    expect(home.match(/>Sign out<\/button>/g)).toHaveLength(1);
    state.headers = new Headers();
    const signInHtml = renderToStaticMarkup(await SignInPage({ searchParams: Promise.resolve({}) }));
    expect(signInHtml).not.toContain('aria-label="Main navigation"');
  });
});

it("manages mappings and notes through authenticated routes while preserving loaded rows", async () => {
  await signIn();
  expect(renderToStaticMarkup(await MappingsPage())).toContain("No mappings yet");
  expect(renderToStaticMarkup(await NotesPage())).toContain("No notes yet");
  await addFolder({ name: "Food", parentFolderId: null });
  const [food] = (await getBudgetTree())!.folders;
  await addEnvelope({ name: "Groceries", folderId: food.id });
  await addEnvelope({ name: "Dining", folderId: food.id });
  const { envelopes } = (await getBudgetTree())!;
  const groceries = envelopes.find((row) => row.name === "Groceries")!;
  const dining = envelopes.find((row) => row.name === "Dining")!;
  await addCard({ name: "Example card", format: "amex" });
  const [card] = (await getCards())!;
  const form = new FormData();
  form.set("balance", "10");
  form.set("file", new File(["Date,Description,Amount\n11/13/2026,Example merchant,10\n11/13/2026,Other merchant,20"], "synthetic.csv"));
  expect(await loadRun(card.id, form)).toEqual({ ok: true });
  const rows = (await database.select().from(schema.runRow)).sort((a,b) => a.position - b.position);
  for (const row of rows) await setRowOpen(card.id, row.id, true);
  expect(await setRowEnvelope(card.id, rows[0].id, groceries.id, true)).toEqual({ ok: true });
  expect(await setRowEnvelope(card.id, rows[1].id, dining.id, true)).toEqual({ ok: true });
  const mappings = (await getMappings())!.rows;
  const first = mappings.find((row) => row.text === "Example merchant")!;
  const second = mappings.find((row) => row.text === "Other merchant")!;
  const mappingsHtml = renderToStaticMarkup(await MappingsPage());
  expect(mappingsHtml).toContain("Example merchant");
  expect(mappingsHtml).toContain("Food › Groceries");
  expect(await editMapping(first.id, { text: " ", envelopeId: groceries.id })).toEqual({ error: "Enter match text." });
  expect(await editMapping(first.id, { text: " OTHER    MERCHANT ", envelopeId: groceries.id })).toEqual({ error: "Another mapping already uses this match text. Nothing was saved." });
  expect((await getMappings())!.rows).toEqual(mappings);
  expect(await editMapping(first.id, { text: "Example", envelopeId: dining.id })).toEqual({ ok: true });
  expect((await getMappings())!.rows.find((row) => row.id === first.id)).toMatchObject({ text: "Example", envelopeId: dining.id });
  expect(await deleteEnvelope(dining.id)).toEqual({ error: "This category is used by a mapping and can't be deleted." });
  const input = { text: "Example merchant", envelopeId: groceries.id, amount: "-1,234.50", date: "2026-11-13" };
  for (const invalid of [{ ...input, text: " " }, { ...input, amount: "1.345" }, { ...input, date: "2026-02-30" }]) {
    expect(await addNote(invalid)).toHaveProperty("error");
  }
  expect((await getNotes())!.rows).toEqual([]);
  expect(await addNote(input)).toEqual({ ok: true });
  const [note] = (await getNotes())!.rows;
  expect(note).toMatchObject({ amountCents: -123450, date: input.date, text: input.text, envelopeId: groceries.id });
  const notesHtml = renderToStaticMarkup(await NotesPage());
  for (const value of ["Example merchant", "Food › Groceries", "−$1,234.50", "Nov 13, 2026"]) expect(notesHtml).toContain(value);
  expect(await editNote(note.id, { ...input, date: "2026-02-30" })).toHaveProperty("error");
  expect((await getNotes())!.rows).toEqual([note]);
  expect(await editNote(note.id, { ...input, text: "Changed", amount: "15.25", date: "2026-11-14" })).toEqual({ ok: true });
  expect((await getNotes())!.rows[0]).toMatchObject({ text: "Changed", amountCents: 1525, date: "2026-11-14" });
  expect(await deleteEnvelope(groceries.id)).toEqual({ error: "This category is used by a note and can't be deleted." });
  const loaded = await database.select().from(schema.runRow);
  expect(await deleteMapping(first.id)).toEqual({ ok: true });
  expect(await deleteMapping(second.id)).toEqual({ ok: true });
  expect(await deleteNote(note.id)).toEqual({ ok: true });
  expect(await database.select().from(schema.runRow)).toEqual(loaded);
  expect(await deleteEnvelope(groceries.id)).toEqual({ error: "This category is used in a card's latest run and can't be deleted." });
  expect((await getBudgetTree())!.envelopes).toHaveLength(2);
  expect((await getNotes())!.rows).toEqual([]);
  expect((await getMappings())!.rows).toEqual([]);
});

it("preserves a remembered multiline description through a category-only edit and a subsequent import", async () => {
  await signIn();
  await addEnvelope({ name: "Groceries", folderId: null });
  await addEnvelope({ name: "Dining", folderId: null });
  const { envelopes } = (await getBudgetTree())!;
  const groceries = envelopes.find((row) => row.name === "Groceries")!;
  const dining = envelopes.find((row) => row.name === "Dining")!;
  await addCard({ name: "Example card", format: "amex" });
  const [card] = (await getCards())!;
  const form = new FormData();
  form.set("balance", "10");
  form.set("file", new File(['Date,Description,Amount\n11/13/2026,"Example\r\nShop",10'], "synthetic.csv"));
  expect(await loadRun(card.id, form)).toEqual({ ok: true });
  const [row] = await database.select().from(schema.runRow);
  expect(await setRowOpen(card.id, row.id, true)).toEqual({ ok: true });
  expect(await setRowEnvelope(card.id, row.id, groceries.id, true)).toEqual({ ok: true });
  const [mapping] = (await getMappings())!.rows;
  expect(mapping.text).toBe("Example\r\nShop");
  expect(await editMapping(mapping.id, { text: mapping.text, envelopeId: dining.id })).toEqual({ ok: true });
  expect((await getMappings())!.rows).toMatchObject([{ text: "Example\r\nShop", envelopeId: dining.id }]);
  form.set("file", new File(["Date,Description,Amount\n11/13/2026,Example Shop,10"], "synthetic.csv"));
  expect(await loadRun(card.id, form)).toEqual({ ok: true });
  expect(await database.select().from(schema.runRow)).toMatchObject([{ description: "Example Shop", envelopeId: dining.id, categorySource: "mapping" }]);
});

it("gates fill and settings actions, saves effective target revisions and settings, and refuses foreign fill references", async () => {
  const actorInput = { name: "Example fill", date: "2026-12-21", depositId: null, lines: [{ envelopeId: "other", amountCents: 100 }] };
  const target = { envelopeId: "other", effectiveDate: "2026-12-21", amountCents: 1000, cadence: "monthly" as const };
  expect(await saveFillAction(actorInput)).toBeNull();
  expect(await saveFillTargetAction(target)).toBeNull();
  expect(await saveFillsPerMonthAction(3)).toBeNull();
  await signIn();
  const session = await auth.api.getSession({ headers: state.headers });
  const owner = session!.user.id;
  await database.insert(schema.user).values({ id: "other", name: "Other", email: "other@example.invalid" });
  await database.insert(schema.envelope).values([{ id: "other", userId: "other", name: "Other" }, { id: "mine", userId: owner, name: "Example category" }]);
  await database.insert(schema.budgetAccount).values([{ id: "other-bank", name: "Other bank", kind: "checking", userId: "other" }, { id: "mine-bank", name: "Example checking", kind: "checking", userId: owner }]);
  await database.insert(schema.ledgerTransaction).values([
    { id: "other-deposit", accountId: "other-bank", userId: "other", kind: "income", date: "2026-12-21", amountCents: 1000, payee: "Other", source: "manual" },
    { id: "mine-deposit", accountId: "mine-bank", userId: owner, kind: "income", date: "2026-12-21", amountCents: 1000, payee: "Example", source: "manual" },
  ]);
  expect(renderToStaticMarkup(await FillPage())).toContain("New fill");
  expect(renderToStaticMarkup(await FillPage())).toContain("mine-deposit");
  expect(renderToStaticMarkup(await FillPage())).not.toContain("other-deposit");
  expect(renderToStaticMarkup(await BudgetSettingsPage())).toContain('value="2"');
  expect(await saveFillAction(actorInput)).toEqual({ error: "Category not found." });
  expect(await saveFillAction({ ...actorInput, depositId: "other-deposit", lines: [{ envelopeId: "mine", amountCents: 100 }] })).toEqual({ error: "Deposit is unavailable." });
  expect(await getFills(owner)).toEqual([]);
  expect(await ledger.getChangeLog(owner)).toEqual([]);
  expect(await saveFillTargetAction(target)).toEqual({ error: "Category not found." });
  expect(await saveFillTargetAction({ ...target, envelopeId: "mine", effectiveDate: "2026-12-01" })).toMatchObject({ ok: true });
  expect(await saveFillTargetAction({ ...target, envelopeId: "mine", amountCents: 2000 })).toMatchObject({ ok: true, target: { effectiveDate: "2026-12-21", amountCents: 2000 } });
  expect((await getCategoryTargets(owner, "2026-12-20")).categories[0].target).toMatchObject({ amountCents: 1000 });
  expect(await saveFillsPerMonthAction(1.5)).toMatchObject({ error: expect.any(String) });
  expect(await saveFillsPerMonthAction(3)).toEqual({ ok: true });
  expect(await getFillsPerMonth(owner)).toEqual({ fillsPerMonth: 3 });
  expect(renderToStaticMarkup(await BudgetSettingsPage())).toContain('value="3"');
  expect(await saveFillAction({ ...actorInput, depositId: "mine-deposit", lines: [{ envelopeId: "mine", amountCents: 100 }] })).toMatchObject({ ok: true });
  expect((await ledger.getBalances(owner)).availableCents).toBe(900);
});
