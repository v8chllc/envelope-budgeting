import { readFileSync } from "node:fs";
import { betterAuth } from "better-auth";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import * as schema from "../db/schema";
import { createAuthOptions } from "../server/auth-options";
import { createMcpKey } from "../server/mcp-keys-db";
import { parseServerConfig } from "../server/config";

const state = vi.hoisted(() => ({ auth: undefined as unknown, config: undefined as unknown, headers: new Headers() }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/database", () => ({ getDatabase: () => database }));
vi.mock("@/server/auth", () => ({ getAuth: () => state.auth, getSettingsAuth: () => state.auth }));
vi.mock("@/server/env", () => ({ getServerConfig: () => state.config }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error("REDIRECT " + url); }, notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: () => ({ push: () => {}, refresh: () => {} }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import HomePage from "./page";
import CardsHomePage from "./cards/page";
import TransactionsPage from "./transactions/page";
import AccountsPage from "./accounts/page";
import AccountsSettingsPage from "./settings/accounts/page";
import { addAccount, editAccount, deleteAccount, addTag, getTags, getAccountsView, getBalances, addTransaction, getAccounts, editTransaction, deleteTransaction, saveBatch, undoBatch, getTransactions, getChangeLog } from "../server/ledger-operations";
import SignInPage from "./sign-in/page";
import OnboardingPage from "./onboarding/page";
import ClaudePage from "./settings/claude/page";
import SettingsPage from "./settings/page";
import CategoriesPage from "./settings/categories/page";
import CardsPage from "./settings/cards/page";
import MappingsPage from "./settings/mappings/page";
import NotesPage from "./settings/notes/page";
import { createKey, replaceKey } from "./mcp-key-actions";
import { signOut } from "./sign-out";
import SplitPage from "./cards/[id]/split/page";
import { submitMarkEntered, submitRecordPayment } from "./cards/[id]/split/actions";
import { submitReset } from "./cards-actions";
import CategorizePage from "./cards/[id]/categorize/page";
import ReconcilePage from "./cards/[id]/reconcile/page";
import { getCardsHome, getSplit, loadRun, markRunDone, setRowEnvelope, setRowOpen, updateRunBalance } from "../server/run-operations";
import { addCard, addEnvelope, addFolder, deleteCard, getBudgetTree, getCards } from "../server/budget-operations";
import { addNote } from "../server/category-rules";
import UploadPage from "./cards/[id]/upload/page";
import { submitUpload } from "./cards/[id]/upload/actions";
import { revalidatePath } from "next/cache";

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
  await pool.query('TRUNCATE "card", "envelope", "folder", "session", "account", "user", "verification", "rate_limit" CASCADE');
  state.headers = new Headers(); state.config = config; links.length = 0;
});
afterAll(async () => { await pool.end(); });
async function fixtureOwnerId(): Promise<string> {
  const { rows } = await pool.query<{ id: string }>('select id from "user" where email = $1', ["owner@example.invalid"]);
  if (rows.length !== 1) throw new Error("Expected one fixture owner");
  return rows[0].id;
}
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
describe.sequential("exported page and sign-out server paths", () => {
  it("redirects anonymous and invalid-cookie home requests to sign-in", async () => {
    await expect(HomePage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
    state.headers = new Headers({ cookie: "better-auth.session_token=invalid" });
    await expect(HomePage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
    const html = renderToStaticMarkup(await SignInPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("Envelope Budgeting");
    expect(html).toContain("Single-user app. Only the allowed address can sign in.");
    expect(html).toContain("Sign in");
    expect(html).not.toContain("Continue with Google");
  });
  it.each([
    [undefined, "synthetic-secret"], ["", "synthetic-secret"],
    ["synthetic-client", undefined], ["synthetic-client", ""],
    ["synthetic-client", "synthetic-secret"],
  ])("renders Google only with both settings and keeps callback errors generic", async (id, secret) => {
    state.config = parseServerConfig({ ...environment, GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret });
    const query = { error: "private-provider-error", error_description: "private-address@example.invalid" };
    const html = renderToStaticMarkup(await SignInPage({ searchParams: Promise.resolve(query) }));
    expect(html.includes("Continue with Google")).toBe(Boolean(id && secret));
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(html).toContain("We could not sign you in. Try again, or use a sign-in link.");
    expect(html).not.toContain("private-provider-error");
    expect(html).not.toContain("private-address");
    expect(html).not.toContain("synthetic-secret");
    expect(html).not.toContain("synthetic-client");
    expect(html).toContain("Email me a sign-in link");
  });
  it("renders a real authenticated session and redirects the signed-in sign-in page", async () => {
    await signIn();
    const budget = renderToStaticMarkup(await HomePage());
    expect(budget).toMatch(/<h1[^>]*>Budget<\/h1>/);
    expect(budget).toContain("No envelopes yet");
    const html = renderToStaticMarkup(await CardsHomePage());
    expect(html).toMatch(/<h1[^>]*>Cards<\/h1>/);
    expect(html).not.toContain("Signed in as");
    expect(html).toContain("No cards yet");
    expect(html).toContain("Add a card in Settings, then upload its first export here.");
    expect(html).toMatch(/href="\/settings\/cards"[^>]*>Add a card<\/a>/);
    expect(html).toContain("Sign out");
    await expect(SignInPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(/^REDIRECT \/$/);
  });
  it("renders only the signed-in owner's Budget data", async () => {
    await signIn();
    const ownerId = await fixtureOwnerId();
    await database.insert(schema.user).values({ id: "other-owner", name: "Other example", email: "other@example.invalid" });
    await database.insert(schema.envelope).values([
      { id: "mine", userId: ownerId, name: "Example groceries" },
      { id: "theirs", userId: "other-owner", name: "Other owner category" },
    ]);
    await database.insert(schema.envelopeTarget).values([
      { envelopeId: "mine", effectiveDate: "2020-01-01", amountCents: 10000, cadence: "goal", startDate: "2020-01-01" },
      { envelopeId: "theirs", effectiveDate: "2020-01-01", amountCents: 99999, cadence: "goal", startDate: "2020-01-01" },
    ]);
    const html = renderToStaticMarkup(await HomePage());
    expect(html).toContain("Example groceries");
    expect(html).toContain("$100.00");
    expect(html).not.toContain("Other owner category");
    expect(html).not.toContain("$999.99");
    expect(html).toMatch(/href="\/cards"[^>]*>Cards<\/a>/);
  });
  it("deletes the real session through the exported sign-out action and redirects", async () => {
    await signIn();
    expect(await database.select().from(schema.session)).toHaveLength(1);
    await expect(signOut()).rejects.toThrow(/^REDIRECT \/sign-in$/);
    expect(await database.select().from(schema.session)).toHaveLength(0);
    await expect(HomePage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
  });
  it("does not redirect when revocation fails", async () => {
    await signIn();
    const [current] = await database.select().from(schema.session);
    await pool.query(`CREATE FUNCTION test_session_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private-session-marker'; END $$`);
    await pool.query(`CREATE TRIGGER test_session_failure BEFORE DELETE ON "session" FOR EACH ROW EXECUTE FUNCTION test_session_failure()`);
    try {
      const error = await signOut().then(() => new Error("unexpected success"), (error: Error) => error);
      expect(error.message).toBe("Sign-out failed");
      expect(JSON.stringify(error)).not.toContain(current.id);
      expect(error.message).not.toContain("private-session-marker");
      expect(await database.select().from(schema.session)).toHaveLength(1);
    } finally {
      await pool.query('DROP TRIGGER test_session_failure ON "session"');
      await pool.query('DROP FUNCTION test_session_failure()');
    }
  });
  it("denies an existing session after its address is removed from the allowlist", async () => {
    await signIn();
    state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
    await expect(HomePage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
  });
});


describe.sequential("Cards and Upload server paths", () => {
  const uploadPage = (id: string) => UploadPage({ params: Promise.resolve({ id }) });
  it.each(["anonymous", "invalid", "expired", "removed"])("gates the Upload page and action for a %s session", async (mode) => {
    if (mode === "expired" || mode === "removed") await signIn();
    if (mode === "invalid") state.headers = new Headers({ cookie: "better-auth.session_token=invalid" });
    if (mode === "expired") await pool.query('update "session" set expires_at = now() - interval \'1 day\'');
    if (mode === "removed") state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
    await expect(uploadPage("missing")).rejects.toThrow(/^REDIRECT \/sign-in$/);
    await expect(submitUpload("missing", new FormData())).rejects.toThrow(/^REDIRECT \/sign-in$/);
  });

  it("returns 404 for an unknown card and renders all card choices for a known one", async () => {
    await signIn();
    await expect(uploadPage("missing")).rejects.toThrow(/^NOT_FOUND$/);
    await database.insert(schema.card).values([{ userId: await fixtureOwnerId(), id: "amex", name: "Example Amex", format: "amex" }, { userId: await fixtureOwnerId(), id: "chase", name: "Example Chase", format: "chase" }]);
    const html = renderToStaticMarkup(await uploadPage("amex"));
    expect(html).toContain("Example Amex: upload export");
    expect(html).toMatch(/<option value="amex" selected="">Example Amex<\/option>/);
    expect(html).toMatch(/<option value="chase">Example Chase<\/option>/);
    expect(html).toContain('aria-label="Main navigation"');
    expect(html).toContain("Sign out");
  });

  it("loads the original file through the page action, reports validation and redirects to Reconcile on success", async () => {
    await signIn();
    await database.insert(schema.card).values({ userId: await fixtureOwnerId(), id: "amex", name: "Example Amex", format: "amex" });
    const form = new FormData();
    form.set("balance", "unreadable");
    form.set("file", new File([readFileSync("tests/fixtures/amex-platinum.csv", "utf8")], "synthetic.csv"));
    expect(await submitUpload("amex", form)).toEqual({ kind: "balance_error" });
    expect(await database.select().from(schema.run)).toHaveLength(0);
    form.set("balance", "1,820.35");
    await expect(submitUpload("amex", form)).rejects.toThrow(/^REDIRECT \/cards\/amex\/reconcile$/);
    expect(revalidatePath).toHaveBeenCalledWith("/cards");
    expect(revalidatePath).toHaveBeenCalledWith("/cards/amex/reconcile");
    expect(await database.select().from(schema.run)).toMatchObject([{ cardId: "amex", balanceCents: 182035 }]);
    expect(await database.select().from(schema.runRow)).toHaveLength(6);
    await database.delete(schema.card);
    expect(await submitUpload("amex", form)).toEqual({ kind: "missing_card" });
  });

  it("renders each card's figures, pinned dates and money, step and appropriate upload or Continue link", async () => {
    await signIn();
    await database.insert(schema.envelope).values({ userId: await fixtureOwnerId(), id: "category", name: "Example" });
    for (const [id, name] of [["done", "E Done"], ["split", "D Split"], ["reconcile", "B Reconcile"], ["upload", "A Upload"], ["categorize", "C Categorize"]]) {
      await database.insert(schema.card).values({ userId: await fixtureOwnerId(), id, name, format: "amex" });
      if (id === "upload") continue;
      await database.insert(schema.run).values({ id, cardId: id, uploadedAt: new Date("2026-11-15T02:00:00Z"), balanceCents: id === "reconcile" ? 124018 : 1000, doneAt: id === "done" ? new Date("2026-11-15T02:00:00Z") : null });
      await database.insert(schema.runRow).values([
        { id: id + "-open", runId: id, position: 1, date: "2026-11-14", description: "Synthetic open", amountCents: id === "reconcile" ? 126563 : 1000, open: true, envelopeId: id === "categorize" ? null : "category" },
        { id: id + "-closed", runId: id, position: 2, date: "2026-11-14", description: "Synthetic closed", amountCents: 50000 },
      ]);
    }
    const html = renderToStaticMarkup(await CardsHomePage());
    const rows = [...html.matchAll(/<tr class="border-t[^>]*>(.*?)<\/tr>/g)].map((match) => match[1]);
    const text = (value: string) => value.replace(/<[^>]*>/g, "");
    expect(rows.map((row) => text(row.match(/<th[^>]*>(.*?)<\/th>/)![1]))).toEqual(["A Upload", "B Reconcile", "C Categorize", "D Split", "E Done"]);
    const cells = (row: string) => [...row.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((match) => text(match[1]));
    expect(cells(rows[0]).slice(0, 5)).toEqual(["—", "—", "—", "—", "Upload"]);
    expect(cells(rows[1]).slice(0, 5)).toEqual(["Nov 14", "$1,240.18", "$1,265.63", "−$25.45", "Reconcile"]);
    for (const [index, step] of [[2, "Categorize"], [3, "Split ready"], [4, "Done"]] as const) {
      expect(cells(rows[index]).slice(0, 5)).toEqual(["Nov 14", "$10.00", "$10.00", "$0.00", step]);
    }
    for (const [index, id] of ["upload", "reconcile", "categorize", "split", "done"].entries()) {
      const target = id === "reconcile" || id === "categorize" ? id : id === "upload" ? "upload" : "split";
      const label = target === "split" ? "View split" : target === "upload" ? "Upload export" : "Continue";
      expect(rows[index]).toMatch(new RegExp(`href="/cards/${id}/${target}"[^>]*>${label}</a>`));
      if (target === "split") expect(rows[index]).toMatch(new RegExp(`href="/cards/${id}/upload"[^>]*>Upload export</a>`));
    }
    expect(html).not.toContain("Signed in as");
    expect(html.match(/>Sign out<\/button>/g)).toHaveLength(1);
  });
});

describe.sequential("Cards reset server action", () => {
  function exportForm(balance = "30.00") {
    const form = new FormData();
    form.set("balance", balance);
    form.set("file", new File(["Date,Description,Amount\n11/01/2026,Example Shop,10.00\n11/02/2026,Example Snack,20.00"], "synthetic.csv"));
    return form;
  }

  async function setupCards() {
    await signIn();
    expect(await addCard({ name: "Example Amex", format: "amex" })).toEqual({ ok: true });
    expect(await addCard({ name: "Example Other", format: "amex" })).toEqual({ ok: true });
    const [selected, other] = (await getCards())!;
    expect(await loadRun(selected.id, exportForm())).toEqual({ ok: true });
    expect(await loadRun(other.id, exportForm())).toEqual({ ok: true });
    return { selected, other };
  }

  async function snapshot() {
    return {
      cards: (await pool.query('select * from "card" order by id')).rows,
      folders: (await pool.query('select * from "folder" order by id')).rows,
      categories: (await pool.query('select * from "envelope" order by id')).rows,
      mappings: (await pool.query('select * from "payee_mapping" order by id')).rows,
      notes: (await pool.query('select * from "transaction_note" order by id')).rows,
      runs: (await pool.query('select * from "run" order by id')).rows,
      rows: (await pool.query('select * from "run_row" order by id')).rows,
    };
  }

  it("offers Reset at every run step reached through Settings and the run operations", async () => {
    await signIn();
    expect(await addEnvelope({ name: "Groceries", folderId: null })).toEqual({ ok: true, id: expect.any(String) });
    const [category] = (await getBudgetTree())!.envelopes;
    const steps = ["Upload", "Reconcile", "Categorize", "Split ready", "Done"] as const;
    for (const [index, step] of steps.entries()) {
      expect(await addCard({ name: `Example ${index} ${step}`, format: "amex" })).toEqual({ ok: true });
      const selected = (await getCards())!.find((item) => item.name === `Example ${index} ${step}`)!;
      if (step === "Upload") continue;
      expect(await loadRun(selected.id, exportForm())).toEqual({ ok: true });
      if (step === "Reconcile") continue;
      const current = (await getCardsHome())!.find((item) => item.id === selected.id)!.run!;
      const rows = (await database.select().from(schema.runRow)).filter((row) => row.runId === current.id);
      for (const row of rows) expect(await setRowOpen(selected.id, row.id, true)).toEqual({ ok: true });
      if (step === "Categorize") continue;
      for (const row of rows) expect(await setRowEnvelope(selected.id, row.id, category.id)).toEqual({ ok: true });
      if (step === "Done") expect(await markRunDone(selected.id, current.id)).toEqual({ ok: true });
    }
    const html = renderToStaticMarkup(await CardsHomePage());
    const rows = [...html.matchAll(/<tr class="border-t[^>]*>(.*?)<\/tr>/g)].map((match) => match[1]);
    expect(rows).toHaveLength(steps.length);
    const expected = [["Upload export"], ["Continue", "Reset"], ["Continue", "Reset"], ["View split", "Upload export", "Reset"], ["View split", "Upload export", "Reset"]];
    for (const [index, step] of steps.entries()) {
      expect(rows[index]).toContain(`>${step}</span>`);
      expect([...rows[index].matchAll(/<(?:a|button) [^>]*>(.*?)<\/(?:a|button)>/g)].map((match) => match[1])).toEqual(expected[index]);
    }
  });

  it.each(["Reconcile", "Done"])("deletes only the confirmed upload at %s and preserves saved settings", async (step) => {
    const { selected } = await setupCards();
    expect(await addFolder({ name: "Food", parentFolderId: null })).toEqual({ ok: true, id: expect.any(String) });
    const [folder] = (await getBudgetTree())!.folders;
    expect(await addEnvelope({ name: "Groceries", folderId: folder.id })).toEqual({ ok: true, id: expect.any(String) });
    const [category] = (await getBudgetTree())!.envelopes;
    expect(await addNote({ text: "Example Snack", amount: "20.00", date: "2026-11-02", envelopeId: category.id })).toEqual({ ok: true });
    // Import after creating the note so its source assignment is also present.
    expect(await loadRun(selected.id, exportForm())).toEqual({ ok: true });
    const current = (await getCardsHome())!.find((item) => item.id === selected.id)!.run!;
    const rows = (await database.select().from(schema.runRow)).filter((row) => row.runId === current.id);
    for (const row of rows) expect(await setRowOpen(selected.id, row.id, true)).toEqual({ ok: true });
    const shop = rows.find((row) => row.description === "Example Shop")!;
    expect(await setRowEnvelope(selected.id, shop.id, category.id, true)).toEqual({ ok: true });
    if (step === "Done") {
      expect(await markRunDone(selected.id, current.id)).toEqual({ ok: true });
    } else {
      expect(await updateRunBalance(selected.id, "31.00", current.id)).toEqual({ ok: true });
    }
    expect((await getCardsHome())!.find((item) => item.id === selected.id)!.run!.step).toBe(step);
    const before = await snapshot();
    expect(before.mappings).toHaveLength(1);
    expect(before.notes).toHaveLength(1);
    const owner = (await pool.query('select id from "user" where email = $1', ["owner@example.invalid"])).rows;
    expect((await pool.query("select distinct user_id as id from transaction_note")).rows).toEqual(owner);
    expect((await pool.query("select distinct user_id as id from payee_mapping")).rows).toEqual(owner);
    vi.mocked(revalidatePath).mockClear();
    expect(await submitReset(selected.id, current.id)).toEqual({ ok: true });
    expect(revalidatePath).toHaveBeenCalledWith("/cards");
    expect(await snapshot()).toEqual({
      ...before,
      runs: before.runs.filter((item) => item.id !== current.id),
      rows: before.rows.filter((item) => item.run_id !== current.id),
    });
    expect((await getCardsHome())!.find((item) => item.id === selected.id)).toEqual({ ...selected, run: null });
    const refreshed = renderToStaticMarkup(await CardsHomePage());
    const cleared = [...refreshed.matchAll(/<tr class="border-t[^>]*>(.*?)<\/tr>/g)].map((match) => match[1]).find((row) => row.includes(selected.name))!;
    expect([...cleared.matchAll(/<td[^>]*>(.*?)<\/td>/g)].slice(0, 5).map((match) => match[1].replace(/<[^>]*>/g, ""))).toEqual(["—", "—", "—", "—", "Upload"]);
    expect(cleared).toMatch(/>Upload export<\/a>/);
    expect(cleared).not.toContain(">Reset</button>");
    for (const Page of [ReconcilePage, CategorizePage, SplitPage]) {
      await expect(Page({ params: Promise.resolve({ id: selected.id }) })).rejects.toThrow(new RegExp(`^REDIRECT /cards/${selected.id}/upload$`));
    }
    expect(await loadRun(selected.id, exportForm())).toEqual({ ok: true });
    const fresh = (await getCardsHome())!.find((item) => item.id === selected.id)!.run!;
    expect(fresh.id).not.toBe(current.id);
    const freshRows = (await database.select().from(schema.runRow)).filter((row) => row.runId === fresh.id);
    expect(freshRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ description: "Example Shop", envelopeId: category.id, categorySource: "mapping" }),
      expect.objectContaining({ description: "Example Snack", envelopeId: category.id, categorySource: "note" }),
    ]));
  });

  it.each(["anonymous", "removed"])("preserves data when a %s session requests reset", async (mode) => {
    const { selected } = await setupCards();
    const current = (await getCardsHome())!.find((item) => item.id === selected.id)!.run!;
    const before = await snapshot();
    if (mode === "anonymous") state.headers = new Headers();
    else state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
    vi.mocked(revalidatePath).mockClear();
    await expect(submitReset(selected.id, current.id)).rejects.toThrow(/^REDIRECT \/sign-in$/);
    expect(await snapshot()).toEqual(before);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("rejects mismatched, replaced and deleted run identities without touching any stored data", async () => {
    const { selected, other } = await setupCards();
    const cards = (await getCardsHome())!;
    const old = cards.find((item) => item.id === selected.id)!.run!;
    const otherRun = cards.find((item) => item.id === other.id)!.run!;
    expect(await loadRun(selected.id, exportForm("99.00"))).toEqual({ ok: true });
    const before = await snapshot();
    vi.mocked(revalidatePath).mockClear();
    expect(await submitReset(selected.id, otherRun.id)).toEqual({ error: { kind: "conflict" } });
    expect(await submitReset(selected.id, old.id)).toEqual({ error: { kind: "conflict" } });
    expect(await snapshot()).toEqual(before);
    expect(await deleteCard(selected.id)).toEqual({ ok: true });
    const afterDeletion = await snapshot();
    expect(await submitReset(selected.id, old.id)).toEqual({ error: { kind: "not_found" } });
    expect(await snapshot()).toEqual(afterDeletion);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe.sequential("Reconcile server paths", () => {
  const page = (id: string) => ReconcilePage({ params: Promise.resolve({ id }) });
  it.each(["anonymous", "invalid", "expired", "removed"])("gates Reconcile on the server for a %s session", async (mode) => {
    if (mode === "expired" || mode === "removed") await signIn();
    if (mode === "invalid") state.headers = new Headers({ cookie: "better-auth.session_token=invalid" });
    if (mode === "expired") await pool.query('update "session" set expires_at = now() - interval \'1 day\'');
    if (mode === "removed") state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
    await expect(page("missing")).rejects.toThrow(/^REDIRECT \/sign-in$/);
  });
  it("returns 404 for an unknown card and redirects a card without a run to Upload", async () => {
    await signIn();
    await expect(page("missing")).rejects.toThrow(/^NOT_FOUND$/);
    await database.insert(schema.card).values({ userId: await fixtureOwnerId(), id: "amex", name: "Example Amex", format: "amex" });
    await expect(page("amex")).rejects.toThrow(/^REDIRECT \/cards\/amex\/upload$/);
  });
  it("renders the loaded 23-row run in date and position order with saved ticks and figures", async () => {
    await signIn();
    await database.insert(schema.card).values({ userId: await fixtureOwnerId(), id: "amex", name: "Example Amex", format: "amex" });
    const form = new FormData(); form.set("balance", "486.90");
    const dates = ["11/14/2026", "11/16/2026", "11/15/2026", "11/16/2026"];
    form.set("file", new File(["Date,Description,Amount\n" + Array.from({ length: 23 }, (_, i) => `${dates[i % dates.length]},Example merchant ${i},${i === 3 ? "-25.45" : "10.00"}`).join("\n")], "synthetic.csv"));
    expect(await loadRun("amex", form)).toEqual({ ok: true });
    const [loaded] = await database.select().from(schema.run);
    const saved = await database.select().from(schema.runRow);
    const ticked = saved.find((row) => row.position === 4)!;
    expect(await setRowOpen("amex", ticked.id, true)).toEqual({ ok: true });
    // Pin only the upload timestamp; all run data and ticks came through the real operations.
    await pool.query('update "run" set uploaded_at = $1 where id = $2', [new Date("2026-11-15T02:00:00Z"), loaded.id]);
    const html = renderToStaticMarkup(await page("amex"));
    expect(html).toContain("Example Amex: reconcile");
    expect(html).toContain("23 rows loaded Nov 14 · Tick the rows that make up the balance");
    expect(html).toContain('aria-label="Main navigation"'); expect(html).toContain("Sign out");
    expect(html).toContain("✓ Upload → "); expect(html).toContain("2. Reconcile");
    expect(html).toContain("$486.90"); expect(html).toContain("−$25.45"); expect(html).toContain("$512.35");
    expect(html).toContain("Showing 10 of 23 rows");
    const rows = [...html.matchAll(/<tr class="border-t[^>]*>(.*?)<\/tr>/g)].map((match) => match[1]);
    const expected = saved.sort((a,b) => b.date.localeCompare(a.date) || a.position - b.position).slice(0, 10);
    expect(rows).toHaveLength(10);
    for (const [i,row] of expected.entries()) {
      expect(rows[i]).toContain(row.description);
      if (row.id === ticked.id) { expect(rows[i]).toMatch(/checked=""/); expect(rows[i]).toContain('/>Open</label>'); }
      else { expect(rows[i]).not.toMatch(/checked=""/); expect(rows[i]).toContain('/>Not open</label>'); }
    }
    expect(rows[0]).toContain("Nov 16"); expect(rows[0]).toContain("Example merchant 1");
    expect(rows[1]).toContain("Example merchant 3");
    expect(rows[1]).toMatch(/<td[^>]*><\/td><td[^>]*>−\$25.45<\/td>/);
    expect(await updateRunBalance("amex", "10.00", loaded.id)).toEqual({ ok: true });
    const reloaded = renderToStaticMarkup(await page("amex"));
    expect(reloaded).toContain("$35.45"); expect(reloaded).toContain('checked=""');
  });
});


describe.sequential("Categorize server paths", () => {
  const page = (id: string) => CategorizePage({ params: Promise.resolve({ id }) });
  it.each(["anonymous", "invalid", "expired", "removed"])("gates Categorize on the server for a %s session", async (mode) => {
    if (mode === "expired" || mode === "removed") await signIn();
    if (mode === "invalid") state.headers = new Headers({ cookie: "better-auth.session_token=invalid" });
    if (mode === "expired") await pool.query('update "session" set expires_at = now() - interval \'1 day\'');
    if (mode === "removed") state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
    await expect(page("missing")).rejects.toThrow(/^REDIRECT \/sign-in$/);
  });
  it("returns 404 for an unknown Categorize card and redirects a card without a run to Upload", async () => {
    await signIn();
    await expect(page("missing")).rejects.toThrow(/^NOT_FOUND$/);
    await database.insert(schema.card).values({ userId: await fixtureOwnerId(), id: "amex", name: "Example Amex", format: "amex" });
    await expect(page("amex")).rejects.toThrow(/^REDIRECT \/cards\/amex\/upload$/);
  });
  it("redirects unreconciled runs and renders only ordered open rows with the saved category count", async () => {
    await signIn();
    await database.insert(schema.card).values({ userId: await fixtureOwnerId(), id: "amex", name: "Example Amex", format: "amex" });
    await database.insert(schema.envelope).values({ userId: await fixtureOwnerId(), id: "category", name: "Example category" });
    const form = new FormData(); form.set("balance", "10");
    form.set("file", new File(["Date,Description,Amount\n11/14/2026,Example earlier,10.00\n11/15/2026,Example later first,-2.50\n11/15/2026,Example later second,3.00\n11/16/2026,Example closed,500.00"], "synthetic.csv"));
    expect(await loadRun("amex", form)).toEqual({ ok: true });
    await expect(page("amex")).rejects.toThrow(/^REDIRECT \/cards\/amex\/reconcile$/);
    const [loaded] = await database.select().from(schema.run);
    const saved = await database.select().from(schema.runRow);
    for (const row of saved.filter((item) => item.position < 4)) expect(await setRowOpen("amex", row.id, true)).toEqual({ ok: true });
    expect(await updateRunBalance("amex", "10.50", loaded.id)).toEqual({ ok: true });
    expect(await setRowEnvelope("amex", saved.find((row) => row.position === 1)!.id, "category")).toEqual({ ok: true });
    const html = renderToStaticMarkup(await page("amex"));
    expect(html).toContain("Example Amex: categorize");
    expect(html).toContain("1 of 3 open rows categorized");
    expect(html).toContain('aria-label="Main navigation"'); expect(html).toContain("Sign out");
    expect(html).toContain("✓ Upload → ✓ Reconcile → "); expect(html).toContain("3. Categorize");
    const rows = [...html.matchAll(/<tr class="border-t[^>]*>(.*?)<\/tr>/g)].map((match) => match[1]);
    expect(rows).toHaveLength(3);
    for (const [index, description] of ["Example later first", "Example later second", "Example earlier"].entries()) expect(rows[index]).toContain(description);
    expect(rows[0]).toContain("Nov 15"); expect(rows[0]).toContain("−$2.50");
    expect(rows[1]).toContain("$3.00"); expect(rows[2]).toContain("Example category");
    expect(html).not.toContain("Example closed");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Continue to split<\/button>/);
    for (const row of saved.filter((item) => item.position > 1 && item.position < 4)) await setRowEnvelope("amex", row.id, "category");
    const complete = renderToStaticMarkup(await page("amex"));
    expect(complete).toContain("3 of 3 open rows categorized");
    expect(complete).toMatch(/href="\/cards\/amex\/split"[^>]*>Continue to split<\/a>/);
  });
});

describe.sequential("Split server paths", () => {
  const page = (id: string) => SplitPage({ params: Promise.resolve({ id }) });
  it.each(["anonymous", "invalid", "expired", "removed"])("gates Split and completion on the server for a %s session", async (mode) => {
    if (mode === "expired" || mode === "removed") await signIn();
    if (mode === "invalid") state.headers = new Headers({ cookie: "better-auth.session_token=invalid" });
    if (mode === "expired") await pool.query('update "session" set expires_at = now() - interval \'1 day\'');
    if (mode === "removed") state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
    await expect(page("missing")).rejects.toThrow(/^REDIRECT \/sign-in$/);
    await expect(submitMarkEntered("missing", "unknown-run")).rejects.toThrow(/^REDIRECT \/sign-in$/);
  });
  it("returns 404 for an unknown Split card and redirects a card without a run to Upload", async () => {
    await signIn();
    await expect(page("missing")).rejects.toThrow(/^NOT_FOUND$/);
    await database.insert(schema.card).values({ userId: await fixtureOwnerId(), id: "amex", name: "Example Amex", format: "amex" });
    await expect(page("amex")).rejects.toThrow(/^REDIRECT \/cards\/amex\/upload$/);
  });
  it("guards steps, renders exact tree-ordered nonzero totals and completes the rendered current run", async () => {
    await signIn();
    await database.insert(schema.card).values({ userId: await fixtureOwnerId(), id: "amex", name: "Example Amex", format: "amex" });
    await database.insert(schema.folder).values({ userId: await fixtureOwnerId(), id: "food", name: "Food" });
    await database.insert(schema.envelope).values([
      { userId: await fixtureOwnerId(), id: "root", name: "Allowance" }, { userId: await fixtureOwnerId(), id: "negative", name: "Dining", folderId: "food" }, { userId: await fixtureOwnerId(), id: "zero", name: "Zero", folderId: "food" },
    ]);
    const form = new FormData(); form.set("balance", "58.67");
    form.set("file", new File(["Date,Description,Amount\n11/01/2026,Example allowance,84.12\n11/03/2026,Example refund,-25.45\n11/02/2026,Example debit,10.00\n11/02/2026,Example credit,-10.00\n11/04/2026,Example excluded,999.00"], "synthetic.csv"));
    expect(await loadRun("amex", form)).toEqual({ ok: true });
    await expect(page("amex")).rejects.toThrow(/^REDIRECT \/cards\/amex\/reconcile$/);
    const [loaded] = await database.select().from(schema.run);
    const saved = await database.select().from(schema.runRow);
    for (const row of saved.filter((item) => item.position < 5)) expect(await setRowOpen("amex", row.id, true)).toEqual({ ok: true });
    await expect(page("amex")).rejects.toThrow(/^REDIRECT \/cards\/amex\/categorize$/);
    const ids = ["root", "negative", "zero", "zero", "root"];
    for (const row of saved) {
      if (row.position === 5) await setRowOpen("amex", row.id, true);
      expect(await setRowEnvelope("amex", row.id, ids[row.position - 1])).toEqual({ ok: true });
      if (row.position === 5) await setRowOpen("amex", row.id, false);
    }
    const html = renderToStaticMarkup(await page("amex"));
    expect(html).toContain("Example Amex: split");
    expect(html).toContain("Record this split as the card payment, and enter the same split in Goodbudget until the cutover.");
    expect(html).toContain('aria-label="Main navigation"'); expect(html).toContain("Sign out");
    expect(html).toContain("✓ Upload"); expect(html).toContain("✓ Reconcile"); expect(html).toContain("✓ Categorize"); expect(html).toContain("4. Split");
    expect(html).toMatch(/aria-label="Current balance"[^]*?<p[^>]*>\$58\.67<\/p>/);
    const rows = [...html.matchAll(/<tr class="border-t[^>]*>(.*?)<\/tr>/g)].map((match) => match[1].replace(/<[^>]*>/g, ""));
    expect(rows).toEqual(["Food › Dining−$25.45", "Allowance$84.12", "Total$58.67"]);
    expect(html).not.toContain("Food › Zero"); expect(html).not.toContain("$999.00");
    expect(html).toContain("Copy all"); expect(html).toContain("Mark entered in Goodbudget");
    expect(html).toMatch(/href="\/cards\/amex\/categorize"[^>]*>Back to categorize<\/a>/);
    const ownerId = await fixtureOwnerId();
    await database.insert(schema.budgetAccount).values([
      { id: "checking", userId: ownerId, name: "Example checking", kind: "checking" },
      { id: "savings", userId: ownerId, name: "Example savings", kind: "savings" },
      { id: "cash", userId: ownerId, name: "Example cash", kind: "cash" },
    ]);
    await database.insert(schema.tag).values({ id: "personal", userId: ownerId, name: "Personal" });
    await pool.query("update card set default_account_id='checking', default_tag_id='personal' where id='amex'");
    const snapshot = await getSplit("amex");
    if (snapshot?.kind !== "run") throw new Error("Expected Split");
    expect(snapshot.paymentOptions).toMatchObject({ defaultAccountId: "checking", defaultTagId: "personal", accounts: [{ id: "checking" }, { id: "savings" }] });
    await pool.query("update card set default_account_id='cash' where id='amex'");
    const cashDefault = await getSplit("amex");
    expect(cashDefault).toMatchObject({ paymentOptions: { defaultAccountId: null } });
    const recorded = await submitRecordPayment("amex", loaded.id, { accountId: "checking", date: "2026-12-22", tagId: "personal" });
    expect(recorded).toMatchObject({ ok: true });
    if ("error" in recorded) throw new Error("Payment failed");
    expect(revalidatePath).toHaveBeenCalledWith("/transactions");
    const firstRecorded = renderToStaticMarkup(await page("amex"));
    expect(firstRecorded).toContain("$58.67 from Example checking on Dec 22, 2026, with 2 split lines, tagged Personal.");
    expect(firstRecorded).toContain("View in Transactions");
    expect(firstRecorded).toContain("Mark entered in Goodbudget");
    const oldSnapshot = await getSplit("amex");
    if (oldSnapshot?.kind !== "run") throw new Error("Expected recorded Split");
    expect(await editTransaction(recorded.id, {
      accountId: "savings", date: "2026-12-23", kind: "expense", payee: "Example Amex payment",
      amountCents: -8000, tagId: null, lines: [{ envelopeId: "root", amountCents: -10545 }, { envelopeId: "negative", amountCents: 2545 }],
    })).toEqual({ ok: true });
    const updated = renderToStaticMarkup(await page("amex"));
    expect(updated).toContain("$80.00 from Example savings on Dec 23, 2026, with 2 split lines, no tag.");
    const newSnapshot = await getSplit("amex");
    if (newSnapshot?.kind !== "run") throw new Error("Expected recorded Split");
    expect(newSnapshot.payment?.recordedAt).toEqual(oldSnapshot.payment?.recordedAt);
    expect(await editTransaction(recorded.id, {
      accountId: "savings", date: "2026-12-23", kind: "income", payee: "Example Amex payment",
      amountCents: 8000, tagId: null, lines: [{ envelopeId: "root", amountCents: 8000 }],
    })).toEqual({ ok: true });
    expect(renderToStaticMarkup(await page("amex"))).toContain("$80.00 to Example savings on Dec 23, 2026, with 1 split line, no tag.");
    expect(await submitMarkEntered("amex", "unknown-run")).toEqual({ kind: "conflict" });
    await expect(submitMarkEntered("amex", loaded.id)).rejects.toThrow(/^REDIRECT \/cards$/);
    expect(revalidatePath).toHaveBeenCalledWith("/cards"); expect(revalidatePath).toHaveBeenCalledWith("/cards/amex/split");
    const done = renderToStaticMarkup(await page("amex"));
    expect(done).not.toContain("Mark entered in Goodbudget");
    expect(done).toContain("Copy all"); expect(done).toContain("Back to categorize"); expect(done).toContain("$58.67");
    const home = renderToStaticMarkup(await CardsHomePage());
    expect(home).toContain("Done"); expect(home).toMatch(/href="\/cards\/amex\/split"[^>]*>View split<\/a>/);
    expect(home).toMatch(/href="\/cards\/amex\/upload"[^>]*>Upload export<\/a>/);
    expect(await submitMarkEntered("amex", loaded.id)).toEqual({ kind: "conflict" });
  });
});

describe.sequential("Transactions server page", () => {
  it("redirects missing, invalid and disallowed sessions", async () => {
    await expect(TransactionsPage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
    state.headers = new Headers({ cookie: "better-auth.session_token=invalid" });
    await expect(TransactionsPage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
    await signIn();
    state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
    await expect(TransactionsPage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
  });

  it("loads ledger data only for an allowed session", async () => {
    await signIn();
    expect(renderToStaticMarkup(await TransactionsPage())).toContain("No transactions yet");
    expect(await addAccount({ name: "Synthetic Checking", kind: "checking" })).toEqual({ ok: true });
    const accounts = await getAccounts();
    expect(await addTransaction({
      accountId: accounts![0].id, kind: "expense", date: "2026-12-18",
      payee: "Example Market", amountCents: -1250, source: "manual",
      lines: [{ envelopeId: null, amountCents: -1250 }],
    })).toMatchObject({ ok: true });
    const html = renderToStaticMarkup(await TransactionsPage());
    expect(html).toContain("Example Market");
    expect(html).toContain("Synthetic Checking");
    expect(html).toContain("−$12.50");
    expect(html).toMatch(/href="\/transactions"[^>]*>Transactions<\/a>/);
  });

  it("accepts only a single owned account query and preserves default unfiltered navigation", async () => {
    await signIn();
    await addAccount({ name: "Checking", kind: "checking" });
    await addAccount({ name: "Savings", kind: "savings" });
    const [checking, savings] = (await getAccounts())!;
    const selectedEmpty = renderToStaticMarkup(await TransactionsPage({ searchParams: Promise.resolve({ account: savings.id }) }));
    expect(selectedEmpty).toContain("No transactions yet");
    expect(selectedEmpty).toContain(`<option value="${savings.id}" selected="">Savings</option>`);
    await pool.query(`insert into "user" (id, name, email) values ('other-owner','Example','other@example.invalid');
      insert into budget_account (id, user_id, name, kind) values ('other-bank','other-owner','Other Bank','checking');`);
    for (const [account, payee] of [[checking, "Checking entry"], [savings, "Savings entry"]] as const) {
      expect(await addTransaction({
        accountId: account.id, kind: "expense", date: "2026-12-18", payee, amountCents: -100, source: "manual",
        lines: [{ envelopeId: null, amountCents: -100 }],
      })).toMatchObject({ ok: true });
    }
    const selected = renderToStaticMarkup(await TransactionsPage({ searchParams: Promise.resolve({ account: savings.id }) }));
    expect(selected).toContain(`<option value="${savings.id}" selected="">Savings</option>`);
    expect(selected).toContain("Savings entry");
    expect(selected).not.toContain("Checking entry");
    for (const account of [undefined, "other-bank", "missing", [checking.id, savings.id]]) {
      const html = renderToStaticMarkup(await TransactionsPage({ searchParams: Promise.resolve({ account }) }));
      expect(html).toContain('<option value="" selected="">All accounts</option>');
      expect(html).toContain("Checking entry");
      expect(html).toContain("Savings entry");
      expect(html).not.toContain("Other Bank");
    }
  });
});

describe.sequential("Transactions correction server operations", () => {
  it("edits and deletes a transaction and a transfer, refusing invalid amounts, categories and accounts without writes", async () => {
    await signIn();
    await addAccount({ name: "Example Checking", kind: "checking" });
    await addAccount({ name: "Example Savings", kind: "savings" });
    const accounts = (await getAccounts())!;
    const input = {
      accountId: accounts[0].id, kind: "expense" as const, date: "2026-12-18",
      payee: "Example Market", amountCents: -1250, source: "manual",
      lines: [{ envelopeId: null, amountCents: -1250 }],
    };
    const created = await addTransaction(input);
    if (!created || !("ok" in created)) throw new Error("Unable to create synthetic transaction");
    const before = await getTransactions();
    const log = await getChangeLog();
    expect(await editTransaction(created.id, { ...input, amountCents: -1500 })).toEqual({ error: "Transaction lines must sum to the amount." });
    expect(await editTransaction(created.id, { ...input, lines: [{ envelopeId: "missing", amountCents: -1250 }] })).toEqual({ error: "Choose a valid category." });
    expect(await getTransactions()).toEqual(before);
    expect(await getChangeLog()).toEqual(log);
    expect(await editTransaction(created.id, { ...input, amountCents: -1500, lines: [{ envelopeId: null, amountCents: -1500 }] })).toEqual({ ok: true });
    expect(renderToStaticMarkup(await TransactionsPage())).toContain("−$15.00");
    expect(await deleteTransaction(created.id)).toEqual({ ok: true });
    const transfer = { ...input, kind: "transfer" as const, otherAccountId: accounts[1].id, lines: [] };
    const moved = await addTransaction(transfer);
    if (!moved || !("ok" in moved)) throw new Error("Unable to create synthetic transfer");
    const transferBefore = await getTransactions();
    expect(await editTransaction(moved.id, { ...transfer, otherAccountId: "missing" })).toBeNull();
    expect(await getTransactions()).toEqual(transferBefore);
    expect(await editTransaction(moved.id, { ...transfer, amountCents: -1700 })).toEqual({ ok: true });
    expect(renderToStaticMarkup(await TransactionsPage())).toContain("−$17.00");
    expect(await deleteTransaction(moved.id)).toEqual({ ok: true });
    expect(await getTransactions()).toEqual([]);
  });

  it("undoes an untouched batch and refuses a changed batch without further writes", async () => {
    await signIn();
    await addAccount({ name: "Example Checking", kind: "checking" });
    const accounts = (await getAccounts())!;
    const input = {
      accountId: accounts[0].id, kind: "expense" as const, date: "2026-12-18",
      payee: "Example Market", amountCents: -1250, source: "mcp",
      lines: [{ envelopeId: null, amountCents: -1250 }],
    };
    const untouched = await saveBatch([input]);
    const changed = await saveBatch([input]);
    if (!untouched || !("ok" in untouched) || !changed || !("ok" in changed)) throw new Error("Unable to create synthetic batches");
    expect(await undoBatch(untouched.batchId)).toEqual({ ok: true });
    expect((await getTransactions())!.map((row) => row.id)).toEqual(changed.transactionIds);
    expect(await editTransaction(changed.transactionIds[0], { ...input, amountCents: -1300, lines: [{ envelopeId: null, amountCents: -1300 }] })).toEqual({ ok: true });
    const before = await getTransactions();
    const log = await getChangeLog();
    expect(await undoBatch(changed.batchId)).toEqual({ error: "This batch cannot be undone because its transactions have changed." });
    expect(await getTransactions()).toEqual(before);
    expect(await getChangeLog()).toEqual(log);
  });
});

it("gates every page through the shared page decision and authorizes credential mutations", async () => {
  const pages = [
    HomePage, CardsHomePage, TransactionsPage, AccountsPage, AccountsSettingsPage, SettingsPage, CategoriesPage, CardsPage, MappingsPage, NotesPage, ClaudePage,
    () => UploadPage({ params: Promise.resolve({ id: "missing" }) }),
    () => ReconcilePage({ params: Promise.resolve({ id: "missing" }) }),
    () => CategorizePage({ params: Promise.resolve({ id: "missing" }) }),
    () => SplitPage({ params: Promise.resolve({ id: "missing" }) }),
  ];
  for (const page of [...pages, OnboardingPage]) await expect(page()).rejects.toThrow(/^REDIRECT \/sign-in$/);
  await expect(createKey()).rejects.toThrow(/^REDIRECT \/sign-in$/);
  await expect(replaceKey()).rejects.toThrow(/^REDIRECT \/sign-in$/);
  await signIn(false);
  for (const page of pages) await expect(page()).rejects.toThrow(/^REDIRECT \/onboarding$/);
  await expect(SignInPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(/^REDIRECT \/onboarding$/);
  expect(renderToStaticMarkup(await OnboardingPage())).toContain("Connect Claude to your budget");

  vi.mocked(revalidatePath).mockClear();
  const created = await createKey();
  if (!created) throw new Error("Expected key creation");
  // Onboarding must retain the newly revealed key until its own navigation.
  expect(revalidatePath).not.toHaveBeenCalled();
  expect(created.origin).toBe("http://localhost:3000");
  expect((await createKey()) === null).toBe(true);
  await expect(OnboardingPage()).rejects.toThrow(/^REDIRECT \/$/);
  await expect(SignInPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(/^REDIRECT \/$/);
  expect(renderToStaticMarkup(await HomePage())).toContain("No envelopes yet");
  const settings = renderToStaticMarkup(await ClaudePage());
  expect(settings.includes(created.key)).toBe(false);
  expect(settings).toContain("Not used yet");
  const replacement = await replaceKey();
  if (!replacement) throw new Error("Expected key replacement");
  expect(revalidatePath).toHaveBeenCalledWith("/settings/claude");
  expect(replacement.key !== created.key).toBe(true);
  expect(renderToStaticMarkup(await ClaudePage()).includes(replacement.key)).toBe(false);
  state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
  for (const page of [...pages, OnboardingPage]) await expect(page()).rejects.toThrow(/^REDIRECT \/sign-in$/);
  await expect(createKey()).rejects.toThrow(/^REDIRECT \/sign-in$/);
  await expect(replaceKey()).rejects.toThrow(/^REDIRECT \/sign-in$/);
});


it("reads the signed-in owner's account details and balances from the ledger and gates Accounts", async () => {
  expect(await getAccountsView()).toBeNull();
  await expect(AccountsPage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
  await signIn();
  expect(renderToStaticMarkup(await AccountsPage())).toContain("No accounts yet");
  await addTag({ name: "Example tag" });
  const [tag] = (await getTags())!;
  expect(await addAccount({ name: "Example Bank", kind: "checking", tagId: tag.id, minimumBalanceCents: 5000 })).toEqual({ ok: true });
  expect(await addAccount({ name: "Example Cash", kind: "cash" })).toEqual({ ok: true });
  const accounts = (await getAccounts())!;
  const bank = accounts.find(account => account.name === "Example Bank")!;
  const cash = accounts.find(account => account.name === "Example Cash")!;
  const input = { accountId: bank.id, kind: "income" as const, date: "2026-12-18", payee: "Example", amountCents: 6000, source: "mcp", lines: [{ envelopeId: null, amountCents: 6000 }], cleared: true };
  expect(await addTransaction(input)).toMatchObject({ ok: true });
  expect(await addTransaction({ ...input, kind: "transfer", amountCents: -2000, otherAccountId: cash.id, lines: [], cleared: false })).toMatchObject({ ok: true });
  await pool.query(`insert into "user" (id, name, email) values ('other-owner','Example','other@example.invalid');
    insert into budget_account (id, user_id, name, kind) values ('other-bank','other-owner','Other bank','checking');`);
  const view = (await getAccountsView())!;
  const balances = (await getBalances())!;
  expect(view.accounts.map(({ id, balanceCents, clearedBalanceCents }) => ({ accountId: id, balanceCents, clearedBalanceCents }))).toEqual(balances.accounts);
  expect(view.totalCents).toBe(BigInt(6000));
  expect(view.accounts).toContainEqual(expect.objectContaining({
    id: bank.id, tag: { name: "Example tag", primary: true }, minimumBalanceCents: 5000, balanceCents: 4000, clearedBalanceCents: 6000,
  }));
  const html = renderToStaticMarkup(await AccountsPage());
  expect(html).toContain("$10.00 below minimum");
  expect(html).not.toContain("Other bank");
  state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
  expect(await getAccountsView()).toBeNull();
  await expect(AccountsPage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
});

it("gates account settings and its mutations to the current allowlisted owner", async () => {
  const input = { name: "Example Savings", kind: "savings" as const, tagId: null, minimumBalanceCents: 1000 };
  expect(await getAccounts()).toBeNull();
  expect(await getTags()).toBeNull();
  expect(await addAccount(input)).toBeNull();
  expect(await editAccount("other-bank", input)).toBeNull();
  expect(await deleteAccount("other-bank")).toBeNull();
  await expect(AccountsSettingsPage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
  await signIn();
  await pool.query(`insert into "user" (id, name, email) values ('other-owner','Example','other@example.invalid');
    insert into budget_account (id, user_id, name, kind) values ('other-bank','other-owner','Other Bank','checking');`);
  expect(await editAccount("other-bank", input)).toBeNull();
  expect(await deleteAccount("other-bank")).toBeNull();
  expect(await addAccount(input)).toEqual({ ok: true });
  expect(renderToStaticMarkup(await AccountsSettingsPage())).toContain("Example Savings");
  expect(renderToStaticMarkup(await AccountsSettingsPage())).not.toContain("Other Bank");
  const [account] = (await getAccounts())!;
  const before = (await pool.query("select * from budget_account order by id")).rows;
  state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
  expect(await getAccounts()).toBeNull();
  expect(await getTags()).toBeNull();
  expect(await addAccount({ ...input, name: "Another" })).toBeNull();
  expect(await editAccount(account.id, { ...input, name: "Changed" })).toBeNull();
  expect(await deleteAccount(account.id)).toBeNull();
  expect((await pool.query("select * from budget_account order by id")).rows).toEqual(before);
  await expect(AccountsSettingsPage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
});
