import { readFileSync } from "node:fs";
import { betterAuth } from "better-auth";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import * as schema from "../db/schema";
import { createAuthOptions } from "./auth-options";
import { parseServerConfig } from "./config";

const state = vi.hoisted(() => ({ auth: undefined as unknown, config: undefined as unknown, headers: new Headers() }));
vi.mock("server-only", () => ({}));
vi.mock("./database", () => ({ getDatabase: () => database }));
vi.mock("./auth", () => ({ getAuth: () => state.auth, getSettingsAuth: () => state.auth }));
vi.mock("./env", () => ({ getServerConfig: () => state.config }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));
import { addCard, getCards } from "./budget-operations";
import { getCardsHome, getCategorize, getSplit, getReconcile, loadRun, markRunDone, recordPayment, resetRun, setRowEnvelope, setRowOpen, setRowsEnvelope, updateRunBalance } from "./run-operations";
import * as ledger from "./ledger-operations";
import { amex } from "../lib/transformers/amex";
import { chase } from "../lib/transformers/chase";
import { bulkCategorySelection } from "../lib/bulk-category-selection";
import { MAX_EXPORT_BYTES } from "../lib/upload-limit";

const databaseUrl = localTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const pool = new Pool({ connectionString: databaseUrl });
const database = drizzle(pool, { schema });
const environment = {
  NODE_ENV: "test", DATABASE_URL: databaseUrl, BETTER_AUTH_URL: "http://localhost:3000",
  BETTER_AUTH_SECRET: "synthetic-run-secret-at-least-32-characters", AUTH_EMAIL_ALLOWLIST: "owner@example.invalid",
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
async function fixtureOwnerId(): Promise<string> {
  const { rows } = await pool.query<{ id: string }>('select id from "user" where email = $1', ["owner@example.invalid"]);
  if (rows.length !== 1) throw new Error("Expected one fixture owner");
  return rows[0].id;
}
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

const fixture = (name: string) => readFileSync(`tests/fixtures/${name}.csv`, "utf8");
function upload(name: string, balance = "1,820.35") {
  const form = new FormData();
  form.set("balance", balance);
  form.set("file", new File([fixture(name)], `${name}.csv`, { type: "text/csv" }));
  return form;
}
async function runSnapshot() {
  return {
    runs: (await pool.query('select * from "run" order by id')).rows,
    rows: (await pool.query('select * from "run_row" order by id')).rows,
  };
}
async function seedCards() {
  await addCard({ name: "Example Amex", format: "amex" });
  await addCard({ name: "Example Chase", format: "chase" });
  const [amexCard, chaseCard] = (await getCards())!;
  return { amexCard, chaseCard };
}

describe.sequential("authenticated run operations", () => {
  it("loads only converted rows, replaces one card's run and leaves another card untouched", async () => {
    await signIn(); const { amexCard, chaseCard } = await seedCards();
    const before = Date.now();
    const original = upload("amex-platinum");
    original.set("format", "chase");
    original.set("rows", JSON.stringify([{ description: "Forged client row", amountCents: 1 }]));
    expect(await loadRun(amexCard.id, original)).toEqual({ ok: true });
    const [firstRun] = await database.select().from(schema.run);
    expect(firstRun).toMatchObject({ cardId: amexCard.id, balanceCents: 182035, doneAt: null });
    expect(firstRun.uploadedAt.valueOf()).toBeGreaterThanOrEqual(before);
    expect(firstRun.uploadedAt.valueOf()).toBeLessThanOrEqual(Date.now());
    const converted = amex(fixture("amex-platinum"));
    expect(converted.kind).toBe("rows");
    if (converted.kind !== "rows") throw new Error("Fixture did not convert");
    expect((await database.select().from(schema.runRow)).sort((a, b) => a.position - b.position).map(({ date, description, amountCents, position, open, envelopeId, runId }) => ({ date, description, amountCents, position, open, envelopeId, runId }))).toEqual(converted.rows.map((row) => ({ ...row, open: false, envelopeId: null, runId: firstRun.id })));
    const saved = JSON.stringify(await runSnapshot());
    expect(saved).not.toContain("DISTINCTIVE_FAKE_MEMBER_ZEBRA");
    expect(saved).not.toContain("FAKE_ACCOUNT_00007777");
    expect(await loadRun(chaseCard.id, upload("chase", "-12.50"))).toEqual({ ok: true });
    const otherRun = (await database.select().from(schema.run)).find((row) => row.cardId === chaseCard.id)!;
    const otherRows = (await database.select().from(schema.runRow)).filter((row) => row.runId === otherRun.id);
    expect(otherRun.balanceCents).toBe(-1250);
    const convertedChase = chase(fixture("chase"));
    if (convertedChase.kind !== "rows") throw new Error("Fixture did not convert");
    expect(otherRows.sort((a, b) => a.position - b.position).map(({ date, description, amountCents, position }) => ({ date, description, amountCents, position }))).toEqual(convertedChase.rows);
    expect(await loadRun(amexCard.id, upload("amex-business", "1820.35"))).toEqual({ ok: true });
    const runs = await database.select().from(schema.run);
    expect(runs).toHaveLength(2);
    const replacement = runs.find((row) => row.cardId === amexCard.id)!;
    expect(replacement.id).not.toBe(firstRun.id);
    const second = amex(fixture("amex-business"));
    if (second.kind !== "rows") throw new Error("Fixture did not convert");
    expect((await database.select().from(schema.runRow)).filter((row) => row.runId === replacement.id).sort((a, b) => a.position - b.position).map(({ date, description, amountCents, position, open }) => ({ date, description, amountCents, position, open }))).toEqual(second.rows.map((row) => ({ ...row, open: false })));
    expect((await database.select().from(schema.runRow)).some((row) => row.runId === firstRun.id)).toBe(false);
    expect(runs.find((row) => row.cardId === chaseCard.id)).toEqual(otherRun);
    expect((await database.select().from(schema.runRow)).filter((row) => row.runId === otherRun.id)).toEqual(otherRows);
  });

  it("preserves the previous run on wrong headers, unreadable balance, empty data or bad rows", async () => {
    await signIn(); const { amexCard } = await seedCards();
    expect(await loadRun(amexCard.id, upload("amex-platinum"))).toEqual({ ok: true });
    const before = await runSnapshot();
    expect(await loadRun(amexCard.id, upload("chase"))).toEqual({ error: { kind: "columns_mismatch" } });
    expect(await loadRun(amexCard.id, upload("amex-business", "unreadable"))).toEqual({ error: { kind: "balance_error" } });
    const form = upload("amex-business");
    form.set("file", new File(["Date,Description,Amount\n"], "empty.csv"));
    expect(await loadRun(amexCard.id, form)).toEqual({ error: { kind: "no_rows" } });
    form.set("file", new File(["Date,Description,Amount\n02/30/2026,Example,12.00"], "bad.csv"));
    expect(await loadRun(amexCard.id, form)).toEqual({ error: { kind: "bad_row", row: 1 } });
    expect(await runSnapshot()).toEqual(before);
  });

  it("uses a fixed error for unexpected database failure", async () => {
    await signIn(); const { amexCard } = await seedCards();
    const spy = vi.spyOn(database, "transaction").mockRejectedValueOnce(new Error("Synthetic query parameters must not escape"));
    try {
      await expect(loadRun(amexCard.id, upload("amex-platinum"))).rejects.toThrow(/^Unable to load this export\.$/);
    } finally { spy.mockRestore(); }
  });

  it("keeps the Upload file limit when a Server Action body can carry more", async () => {
    await signIn(); const { amexCard } = await seedCards();
    expect(await loadRun(amexCard.id, upload("amex-platinum"))).toEqual({ ok: true });
    const before = await runSnapshot();
    const csv = "Date,Description,Amount\n01/01/2000,Example,0".padEnd(MAX_EXPORT_BYTES + 1);
    const form = new FormData();
    form.set("balance", "0");
    form.set("file", new File([csv], "example.csv"));
    await expect(loadRun(amexCard.id, form)).rejects.toThrow(/^Unable to load this export\.$/);
    expect(await runSnapshot()).toEqual(before);
  });

  it("serializes concurrent replacements without combining files", async () => {
    await signIn(); const { amexCard } = await seedCards();
    expect(await Promise.all([
      loadRun(amexCard.id, upload("amex-platinum", "42.15")),
      loadRun(amexCard.id, upload("amex-business", "64.20")),
    ])).toEqual([{ ok: true }, { ok: true }]);
    const runs = await database.select().from(schema.run);
    expect(runs).toHaveLength(1);
    const expected = amex(fixture(runs[0].balanceCents === 4215 ? "amex-platinum" : "amex-business"));
    if (expected.kind !== "rows") throw new Error("Fixture did not convert");
    expect((await database.select().from(schema.runRow)).sort((a, b) => a.position - b.position).map(({ date, description, amountCents, position }) => ({ date, description, amountCents, position }))).toEqual(expected.rows);
  });

  it.each(["anonymous", "invalid", "expired", "removed"])("returns no data and changes no run for a %s session", async (mode) => {
    await signIn(); const { amexCard } = await seedCards();
    await loadRun(amexCard.id, upload("amex-platinum"));
    if (mode === "anonymous") state.headers = new Headers();
    if (mode === "invalid") state.headers = new Headers({ cookie: "better-auth.session_token=invalid" });
    if (mode === "expired") await pool.query('update "session" set expires_at = now() - interval \'1 day\'');
    if (mode === "removed") state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
    const before = await runSnapshot();
    expect(await loadRun(amexCard.id, upload("amex-business"))).toBeNull();
    expect(await getCardsHome()).toBeNull();
    expect(await runSnapshot()).toEqual(before);
  });

  it("saves ticks only within the card's current run and resumes saved values", async () => {
    await signIn(); const { amexCard, chaseCard } = await seedCards();
    await loadRun(amexCard.id, upload("amex-platinum"));
    await loadRun(chaseCard.id, upload("chase"));
    const loaded = await getReconcile(amexCard.id);
    if (loaded?.kind !== "run") throw new Error("Expected loaded run");
    const row = loaded.rows[0];
    const before = await runSnapshot();
    expect(await setRowOpen(amexCard.id, row.id, true)).toEqual({ ok: true });
    const ticked = await runSnapshot();
    expect(ticked.runs).toEqual(before.runs);
    expect(ticked.rows).toEqual(before.rows.map((item) => item.id === row.id ? { ...item, open: true } : item));
    const resumed = await getReconcile(amexCard.id);
    expect(resumed?.kind === "run" && resumed.rows.find((item) => item.id === row.id)?.open).toBe(true);
    expect(await setRowOpen(amexCard.id, row.id, false)).toEqual({ ok: true });
    expect(await runSnapshot()).toEqual(before);
    const other = await getReconcile(chaseCard.id);
    if (other?.kind !== "run") throw new Error("Expected other run");
    for (const id of [other.rows[0].id, "unknown-row"]) {
      expect(await setRowOpen(amexCard.id, id, true)).toEqual({ error: { kind: "not_found" } });
      expect(await runSnapshot()).toEqual(before);
    }
    await loadRun(amexCard.id, upload("amex-business"));
    const replaced = await runSnapshot();
    expect(await setRowOpen(amexCard.id, row.id, true)).toEqual({ error: { kind: "not_found" } });
    expect(await runSnapshot()).toEqual(replaced);
  });

  it("updates only the selected balance and rejects invalid values without changing ticks", async () => {
    await signIn(); const { amexCard, chaseCard } = await seedCards();
    await loadRun(amexCard.id, upload("amex-platinum", "0"));
    await loadRun(chaseCard.id, upload("chase", "45"));
    const loaded = await getReconcile(amexCard.id);
    if (loaded?.kind !== "run") throw new Error("Expected loaded run");
    await setRowOpen(amexCard.id, loaded.rows[0].id, true);
    const before = await runSnapshot();
    expect(await updateRunBalance(amexCard.id, "1,820.35", loaded.run.id)).toEqual({ ok: true });
    const changed = await runSnapshot();
    expect(changed.rows).toEqual(before.rows);
    expect(changed.runs).toEqual(before.runs.map((item) => item.card_id === amexCard.id ? { ...item, balance_cents: "182035" } : item));
    for (const value of ["", "12.345"]) {
      expect(await updateRunBalance(amexCard.id, value, loaded.run.id)).toEqual({ error: { kind: "balance_error" } });
      expect(await runSnapshot()).toEqual(changed);
    }
    expect(await updateRunBalance("missing-card", "10", loaded.run.id)).toEqual({ error: { kind: "not_found" } });
    expect(await runSnapshot()).toEqual(changed);
  });

  it("refuses a stale balance snapshot without changing a replacement upload or another card", async () => {
    await signIn(); const { amexCard, chaseCard } = await seedCards();
    await loadRun(amexCard.id, upload("amex-platinum", "100"));
    const original = await getReconcile(amexCard.id);
    if (original?.kind !== "run") throw new Error("Expected original run");
    await loadRun(amexCard.id, upload("amex-business", "200"));
    await loadRun(chaseCard.id, upload("chase", "300"));
    const replacement = await getReconcile(amexCard.id);
    const other = await getReconcile(chaseCard.id);
    if (replacement?.kind !== "run" || other?.kind !== "run") throw new Error("Expected current runs");
    expect(replacement.run.id).not.toBe(original.run.id);
    await setRowOpen(amexCard.id, replacement.rows[0].id, true);
    const before = await runSnapshot();
    for (const expected of [original.run.id, other.run.id, "unknown-run", undefined as unknown as string]) {
      expect(await updateRunBalance(amexCard.id, "999", expected)).toEqual({ error: { kind: "conflict" } });
      expect(await runSnapshot()).toEqual(before);
    }
    expect(await updateRunBalance(amexCard.id, "250", replacement.run.id)).toEqual({ ok: true });
    const changed = await runSnapshot();
    expect(changed.rows).toEqual(before.rows);
    expect(changed.runs).toEqual(before.runs.map((item) => item.id === replacement.run.id ? { ...item, balance_cents: "25000" } : item));
  });

  it.each(["anonymous", "invalid", "expired", "removed"])("denies reconcile reads and mutations for a %s session", async (mode) => {
    await signIn(); const { amexCard } = await seedCards();
    await loadRun(amexCard.id, upload("amex-platinum"));
    const loaded = await getReconcile(amexCard.id);
    if (loaded?.kind !== "run") throw new Error("Expected loaded run");
    if (mode === "anonymous") state.headers = new Headers();
    if (mode === "invalid") state.headers = new Headers({ cookie: "better-auth.session_token=invalid" });
    if (mode === "expired") await pool.query('update "session" set expires_at = now() - interval \'1 day\'');
    if (mode === "removed") state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
    const before = await runSnapshot();
    expect(await getReconcile(amexCard.id)).toBeNull();
    expect(await setRowOpen(amexCard.id, loaded.rows[0].id, true)).toBeNull();
    expect(await updateRunBalance(amexCard.id, "45", loaded.run.id)).toBeNull();
    expect(await runSnapshot()).toEqual(before);
  });

  it("derives figures and every step in card-name order from current rows", async () => {
    await signIn();
    for (const name of ["E Done", "C Categorize", "A Upload", "D Split", "B Reconcile"]) await addCard({ name, format: "amex" });
    const cards = (await getCards())!;
    await database.insert(schema.envelope).values({ userId: await fixtureOwnerId(), id: "category", name: "Example" });
    for (const selected of cards.slice(1)) {
      await database.insert(schema.run).values({ id: selected.id, cardId: selected.id, balanceCents: selected.name === "B Reconcile" ? 500 : 1000, doneAt: selected.name === "E Done" ? new Date("2026-11-14T18:00:00Z") : null });
      await database.insert(schema.runRow).values([
        { id: selected.id + "-open", runId: selected.id, position: 1, date: "2026-11-14", description: "Open", amountCents: 1000, open: true, envelopeId: selected.name === "C Categorize" ? null : "category" },
        { id: selected.id + "-closed", runId: selected.id, position: 2, date: "2026-11-14", description: "Closed", amountCents: 50000 },
      ]);
    }
    const home = (await getCardsHome())!;
    expect(home.map((row) => row.name)).toEqual(["A Upload", "B Reconcile", "C Categorize", "D Split", "E Done"]);
    expect(home[0].run).toBeNull();
    expect(home.slice(1).map((row) => ({ balance: row.run!.balanceCents, total: row.run!.openTotalCents, difference: row.run!.differenceCents, step: row.run!.step }))).toEqual([
      { balance: 500, total: 1000, difference: -500, step: "Reconcile" },
      { balance: 1000, total: 1000, difference: 0, step: "Categorize" },
      { balance: 1000, total: 1000, difference: 0, step: "Split ready" },
      { balance: 1000, total: 1000, difference: 0, step: "Done" },
    ]);
  });
  it("saves an envelope only on the current card's open row and leaves every other row unchanged", async () => {
    await signIn(); const { amexCard, chaseCard } = await seedCards();
    await database.insert(schema.envelope).values({ userId: await fixtureOwnerId(), id: "example-category", name: "Example category" });
    await loadRun(amexCard.id, upload("amex-platinum"));
    await loadRun(chaseCard.id, upload("chase"));
    const loaded = await getReconcile(amexCard.id);
    const other = await getReconcile(chaseCard.id);
    if (loaded?.kind !== "run" || other?.kind !== "run") throw new Error("Expected runs");
    await setRowOpen(chaseCard.id, other.rows[0].id, true);
    await setRowOpen(amexCard.id, loaded.rows[0].id, true);
    const before = await runSnapshot();
    expect(await setRowEnvelope(amexCard.id, loaded.rows[0].id, "example-category")).toEqual({ ok: true });
    const saved = await runSnapshot();
    expect(saved.runs).toEqual(before.runs);
    expect(saved.rows).toEqual(before.rows.map((row) => row.id === loaded.rows[0].id ? { ...row, envelope_id: "example-category" } : row));
    const resumed = await getCategorize(amexCard.id);
    expect(resumed?.kind === "run" && resumed.rows.find((row) => row.id === loaded.rows[0].id)?.envelopeId).toBe("example-category");
    for (const [rowId, categoryId] of [[loaded.rows[1].id, "example-category"], [other.rows[0].id, "example-category"], ["unknown-row", "example-category"], [loaded.rows[0].id, "unknown-envelope"]]) {
      expect(await setRowEnvelope(amexCard.id, rowId, categoryId)).toEqual({ error: { kind: "not_found" } });
      expect(await runSnapshot()).toEqual(saved);
    }
    await loadRun(amexCard.id, upload("amex-business"));
    const replaced = await runSnapshot();
    expect(await setRowEnvelope(amexCard.id, loaded.rows[0].id, "example-category")).toEqual({ error: { kind: "not_found" } });
    expect(await runSnapshot()).toEqual(replaced);
  });

  it("sets an envelope on exactly the selected open rows and rejects an invalid bulk selection atomically", async () => {
    await signIn();
    const { amexCard, chaseCard } = await seedCards();
    await database.insert(schema.envelope).values([
      { userId: await fixtureOwnerId(), id: "dining", name: "Dining" },
      { userId: await fixtureOwnerId(), id: "groceries", name: "Groceries" },
    ]);
    await loadRun(amexCard.id, upload("amex-platinum"));
    await loadRun(chaseCard.id, upload("chase"));
    const current = await getReconcile(amexCard.id);
    const other = await getReconcile(chaseCard.id);
    if (current?.kind !== "run" || other?.kind !== "run") throw new Error("Expected runs");
    const [first, second, third, unselected, closed] = current.rows;
    for (const row of [first, second, third, unselected]) await setRowOpen(amexCard.id, row.id, true);
    await setRowOpen(chaseCard.id, other.rows[0].id, true);
    await setRowEnvelope(amexCard.id, first.id, "dining");
    await setRowEnvelope(amexCard.id, unselected.id, "dining");

    const before = await runSnapshot();
    const selected = [first.id, second.id, third.id];
    const invalidSelections = [
      { rowIds: [second.id, closed.id], envelopeId: "groceries" },
      { rowIds: [second.id, other.rows[0].id], envelopeId: "groceries" },
      { rowIds: [second.id, "unknown-row"], envelopeId: "groceries" },
      { rowIds: selected, envelopeId: "unknown-envelope" },
      { rowIds: [], envelopeId: "groceries" },
    ];
    for (const { rowIds, envelopeId } of invalidSelections) {
      const selection = { batches: rowIds.map((id) => ({ rowIds: [id] })) };
      expect(await setRowsEnvelope(amexCard.id, selection, envelopeId)).toEqual({ error: { kind: "not_found" } });
      expect(await runSnapshot()).toEqual(before);
    }
    const malformed = JSON.parse('{"batches":[{"rowIds":false}]}');
    expect(await setRowsEnvelope(amexCard.id, malformed, "groceries")).toEqual({ error: { kind: "not_found" } });
    expect(await runSnapshot()).toEqual(before);

    expect(await setRowsEnvelope(amexCard.id, { batches: [{ rowIds: [first.id] }, { rowIds: [second.id, third.id] }] }, "groceries")).toEqual({ ok: true });
    const saved = await runSnapshot();
    expect(saved.runs).toEqual(before.runs);
    expect(saved.rows).toEqual(before.rows.map((row) => selected.includes(row.id) ? { ...row, envelope_id: "groceries" } : row));
  });

  it("reads ordered open rows and category paths, with exact nonzero split sums in tree order", async () => {
    await signIn(); const { amexCard } = await seedCards();
    await database.insert(schema.folder).values([{ userId: await fixtureOwnerId(), id: "food", name: "Food" }, { userId: await fixtureOwnerId(), id: "archive", name: "Archive", parentFolderId: "food" }]);
    await database.insert(schema.envelope).values([
      { userId: await fixtureOwnerId(), id: "root", name: "Allowance" }, { userId: await fixtureOwnerId(), id: "negative", name: "Dining", folderId: "food" }, { userId: await fixtureOwnerId(), id: "zero", name: "Zero", folderId: "food" }, { userId: await fixtureOwnerId(), id: "archived", name: "Other", folderId: "archive" },
    ]);
    const form = new FormData(); form.set("balance", "58.67");
    form.set("file", new File(["Date,Description,Amount\n11/01/2026,Example allowance,84.12\n11/03/2026,Example refund,-25.45\n11/02/2026,Example debit,10.00\n11/02/2026,Example credit,-10.00\n11/04/2026,Example excluded,999.00"], "synthetic.csv"));
    expect(await loadRun(amexCard.id, form)).toEqual({ ok: true });
    const loaded = await getReconcile(amexCard.id);
    if (loaded?.kind !== "run") throw new Error("Expected run");
    const envelopeIds = ["root", "negative", "zero", "zero", "root"];
    for (const row of loaded.rows) {
      await setRowOpen(amexCard.id, row.id, true);
      await setRowEnvelope(amexCard.id, row.id, envelopeIds[row.position - 1]);
      if (row.position === 5) await setRowOpen(amexCard.id, row.id, false);
    }
    const categorize = await getCategorize(amexCard.id);
    if (categorize?.kind !== "run") throw new Error("Expected category snapshot");
    expect(categorize.rows.map((row) => row.description)).toEqual(["Example refund", "Example debit", "Example credit", "Example allowance"]);
    expect(categorize.categories).toEqual([
      { id: "root", path: "Allowance", folderId: null, group: null },
      { id: "negative", path: "Food › Dining", folderId: "food", group: "Food" },
      { id: "zero", path: "Food › Zero", folderId: "food", group: "Food" },
      { id: "archived", path: "Food › Archive › Other", folderId: "archive", group: "Food › Archive" },
    ]);
    const split = await getSplit(amexCard.id);
    if (split?.kind !== "run") throw new Error("Expected split snapshot");
    expect(split.run.step).toBe("Split ready");
    expect(split.run.balanceCents).toBe(5867);
    expect(split.categories.map(({ path, amountCents }) => ({ path, amountCents }))).toEqual([
      { path: "Food › Dining", amountCents: -2545 }, { path: "Allowance", amountCents: 8412 },
    ]);
    expect(split.totalCents).toBe(5867);
  });

  it("carries stable folder IDs for ambiguous picker headings in Settings folder order", async () => {
    await signIn(); const { amexCard } = await seedCards();
    await database.insert(schema.folder).values([
      { userId: await fixtureOwnerId(), id: "food", name: "Food" }, { userId: await fixtureOwnerId(), id: "flat-fruit", name: "Food › Fruit" }, { userId: await fixtureOwnerId(), id: "top-level", name: "top-level" },
    ]);
    await database.insert(schema.folder).values([
      { userId: await fixtureOwnerId(), id: "nested-fruit", name: "Fruit", parentFolderId: "food" },
      { userId: await fixtureOwnerId(), id: "vegetables", name: "Vegetables", parentFolderId: "food" },
    ]);
    await database.insert(schema.envelope).values([
      { userId: await fixtureOwnerId(), id: "root", name: "Allowance" },
      { userId: await fixtureOwnerId(), id: "flat", name: "Pears", folderId: "flat-fruit" },
      { userId: await fixtureOwnerId(), id: "named-root", name: "Shared", folderId: "top-level" },
      { userId: await fixtureOwnerId(), id: "between", name: "Carrots", folderId: "vegetables" },
      { userId: await fixtureOwnerId(), id: "nested", name: "Apples", folderId: "nested-fruit" },
    ]);
    await loadRun(amexCard.id, upload("amex-platinum"));
    const snapshot = await getCategorize(amexCard.id);
    if (snapshot?.kind !== "run") throw new Error("Expected run");
    expect(snapshot.categories).toEqual([
      { id: "root", path: "Allowance", folderId: null, group: null },
      { id: "nested", path: "Food › Fruit › Apples", folderId: "nested-fruit", group: "Food › Fruit" },
      { id: "between", path: "Food › Vegetables › Carrots", folderId: "vegetables", group: "Food › Vegetables" },
      { id: "flat", path: "Food › Fruit › Pears", folderId: "flat-fruit", group: "Food › Fruit" },
      { id: "named-root", path: "top-level › Shared", folderId: "top-level", group: "top-level" },
    ]);
  });

  it("marks only a Split ready current run done and rejects Categorize, Done and replaced identities", async () => {
    await signIn(); const { amexCard } = await seedCards();
    await database.insert(schema.envelope).values({ userId: await fixtureOwnerId(), id: "example-category", name: "Example category" });
    await loadRun(amexCard.id, upload("amex-platinum"));
    const loaded = await getReconcile(amexCard.id);
    if (loaded?.kind !== "run") throw new Error("Expected run");
    const row = loaded.rows.find((item) => item.amountCents > 0)!;
    await setRowOpen(amexCard.id, row.id, true);
    const unreconciled = await runSnapshot();
    expect(await markRunDone(amexCard.id, loaded.run.id)).toEqual({ error: { kind: "conflict" } });
    expect(await runSnapshot()).toEqual(unreconciled);
    await updateRunBalance(amexCard.id, (row.amountCents / 100).toFixed(2), loaded.run.id);
    expect((await getCardsHome())![0].run!.step).toBe("Categorize");
    const uncategorized = await runSnapshot();
    expect(await markRunDone(amexCard.id, loaded.run.id)).toEqual({ error: { kind: "conflict" } });
    expect(await runSnapshot()).toEqual(uncategorized);
    await setRowEnvelope(amexCard.id, row.id, "example-category");
    expect((await getCardsHome())![0].run!.step).toBe("Split ready");
    const ready = await runSnapshot();
    const before = Date.now();
    expect(await markRunDone(amexCard.id, loaded.run.id)).toEqual({ ok: true });
    const done = await runSnapshot();
    expect(done.rows).toEqual(ready.rows);
    expect(done.runs[0].done_at.valueOf()).toBeGreaterThanOrEqual(before);
    expect(done.runs[0].done_at.valueOf()).toBeLessThanOrEqual(Date.now());
    expect(done.runs).toEqual(ready.runs.map((run) => ({ ...run, done_at: done.runs[0].done_at })));
    expect((await getCardsHome())![0].run!.step).toBe("Done");
    expect(await markRunDone(amexCard.id, loaded.run.id)).toEqual({ error: { kind: "conflict" } });
    expect(await runSnapshot()).toEqual(done);
    await loadRun(amexCard.id, upload("amex-business", "0"));
    const replacement = await runSnapshot();
    expect(await markRunDone(amexCard.id, loaded.run.id)).toEqual({ error: { kind: "conflict" } });
    expect(await runSnapshot()).toEqual(replacement);
  });

  it.each(["category", "bulk category", "tick", "balance"])("clears completion after a successful %s call, including an unchanged value", async (operation) => {
    await signIn(); const { amexCard } = await seedCards();
    await database.insert(schema.envelope).values({ userId: await fixtureOwnerId(), id: "example-category", name: "Example category" });
    await loadRun(amexCard.id, upload("amex-platinum"));
    const loaded = await getReconcile(amexCard.id);
    if (loaded?.kind !== "run") throw new Error("Expected run");
    const row = loaded.rows.find((item) => item.amountCents > 0)!;
    const balance = (row.amountCents / 100).toFixed(2);
    await setRowOpen(amexCard.id, row.id, true);
    await updateRunBalance(amexCard.id, balance, loaded.run.id);
    await setRowEnvelope(amexCard.id, row.id, "example-category");
    expect(await markRunDone(amexCard.id, loaded.run.id)).toEqual({ ok: true });
    expect((await getCardsHome())![0].run!.step).toBe("Done");
    const before = await runSnapshot();
    const result = operation === "category" ? await setRowEnvelope(amexCard.id, row.id, "example-category")
      : operation === "bulk category" ? await setRowsEnvelope(amexCard.id, bulkCategorySelection([row.id]), "example-category")
      : operation === "tick" ? await setRowOpen(amexCard.id, row.id, true)
      : await updateRunBalance(amexCard.id, balance, loaded.run.id);
    expect(result).toEqual({ ok: true });
    const reopened = await runSnapshot();
    expect(reopened.rows).toEqual(before.rows);
    expect(reopened.runs).toEqual(before.runs.map((run) => ({ ...run, done_at: null })));
    expect((await getCardsHome())![0].run!.step).toBe("Split ready");
  });

  it.each(["anonymous", "invalid", "expired", "removed"])("denies category/split reads and mutations for a %s session without changing data", async (mode) => {
    await signIn(); const { amexCard } = await seedCards();
    await database.insert(schema.envelope).values({ userId: await fixtureOwnerId(), id: "example-category", name: "Example category" });
    await loadRun(amexCard.id, upload("amex-platinum"));
    const loaded = await getReconcile(amexCard.id);
    if (loaded?.kind !== "run") throw new Error("Expected run");
    await setRowOpen(amexCard.id, loaded.rows[0].id, true);
    if (mode === "anonymous") state.headers = new Headers();
    if (mode === "invalid") state.headers = new Headers({ cookie: "better-auth.session_token=invalid" });
    if (mode === "expired") await pool.query('update "session" set expires_at = now() - interval \'1 day\'');
    if (mode === "removed") state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
    const before = await runSnapshot();
    expect(await getCategorize(amexCard.id)).toBeNull();
    expect(await getSplit(amexCard.id)).toBeNull();
    expect(await setRowEnvelope(amexCard.id, loaded.rows[0].id, "example-category")).toBeNull();
    expect(await setRowsEnvelope(amexCard.id, bulkCategorySelection([loaded.rows[0].id]), "example-category")).toBeNull();
    expect(await markRunDone(amexCard.id, loaded.run.id)).toBeNull();
    expect(await runSnapshot()).toEqual(before);
  });

});

describe("saved category rules on import", () => {
  it("applies longest normalized mappings and refuses ambiguous matches", async () => {
    await signIn();
    const { amexCard } = await seedCards();
    await database.insert(schema.envelope).values([
      { userId: await fixtureOwnerId(), id: "a", name: "Example A" }, { userId: await fixtureOwnerId(), id: "b", name: "Example B" },
    ]);
    await database.insert(schema.payeeMapping).values([
      { userId: await fixtureOwnerId(), id: "1", text: " SHOP ", envelopeId: "a" },
      { userId: await fixtureOwnerId(), id: "2", text: "example   shop", envelopeId: "b" },
      { userId: await fixtureOwnerId(), id: "3", text: "food", envelopeId: "b" },
    ]);
    const form = new FormData();
    form.set("balance", "0");
    form.set("file", new File(["Date,Description,Amount\n11/01/2026,ExAmPlE    ShOp,10\n11/01/2026,Shop food,12\n11/01/2026,Shop,5"], "synthetic.csv"));
    expect(await loadRun(amexCard.id, form)).toEqual({ ok: true });
    const rows = (await database.select().from(schema.runRow)).sort((a,b) => a.position - b.position);
    expect(rows.map(({ envelopeId, categorySource, open }) => [envelopeId, categorySource, open])).toEqual([
      ["b", "mapping", false], [null, null, false], ["a", "mapping", false],
    ]);
    expect(rows[0].description).toBe("ExAmPlE    ShOp");
    expect(await setRowOpen(amexCard.id, rows[0].id, true)).toEqual({ ok: true });
    expect(await setRowEnvelope(amexCard.id, rows[0].id, "b")).toEqual({ ok: true });
    expect(await setRowOpen(amexCard.id, rows[2].id, true)).toEqual({ ok: true });
    expect(await setRowsEnvelope(amexCard.id, [rows[2].id], "a")).toEqual({ ok: true });
    expect((await database.select().from(schema.runRow)).every((row) => row.categorySource === null)).toBe(true);
  });

  it("assigns closest notes once, respects signed amounts and date limits, rejects ties and reuses notes on replacement", async () => {
    await signIn();
    const { amexCard } = await seedCards();
    await database.insert(schema.envelope).values([
      { userId: await fixtureOwnerId(), id: "a", name: "Example A" }, { userId: await fixtureOwnerId(), id: "b", name: "Example B" },
    ]);
    await database.insert(schema.payeeMapping).values([{ userId: await fixtureOwnerId(), id: "mapping", text: "shop", envelopeId: "a" }]);
    await database.insert(schema.transactionNote).values([
      { userId: await fixtureOwnerId(), id: "1", text: "shop", envelopeId: "b", date: "2026-11-05", amountCents: 1000 },
      { userId: await fixtureOwnerId(), id: "2", text: "shop", envelopeId: "b", date: "2026-11-05", amountCents: 2000 },
      { userId: await fixtureOwnerId(), id: "3", text: "shop", envelopeId: "a", date: "2026-11-05", amountCents: -1000 },
      { userId: await fixtureOwnerId(), id: "4", text: "shop", envelopeId: "a", date: "2026-11-05", amountCents: 3000 },
      { userId: await fixtureOwnerId(), id: "5", text: "shop", envelopeId: "b", date: "2026-11-05", amountCents: 3000 },
      { userId: await fixtureOwnerId(), id: "6", text: "shop", envelopeId: "b", date: "2026-11-05", amountCents: 5000 },
    ]);
    const form = new FormData();
    form.set("balance", "0");
    form.set("file", new File(["Date,Description,Amount\n11/02/2026,Shop,10\n11/05/2026,SHOP,10\n11/08/2026,Shop,20\n11/05/2026,Shop,-10\n11/09/2026,Shop,20\n11/05/2026,Shop,30\n11/05/2026,Shop,40\n11/09/2026,Shop,50"], "synthetic.csv"));
    for (let index = 0; index < 2; index++) {
      expect(await loadRun(amexCard.id, form)).toEqual({ ok: true });
      const rows = (await database.select().from(schema.runRow)).sort((a,b) => a.position - b.position);
      expect(rows.map(({ envelopeId, categorySource, open }) => [envelopeId, categorySource, open])).toEqual([
        ["a", "mapping", false], ["b", "note", false], ["b", "note", false],
        ["a", "note", false], ["a", "mapping", false], [null, null, false], ["a", "mapping", false], ["a", "mapping", false],
      ]);
    }
    expect(await database.select().from(schema.transactionNote)).toHaveLength(6);
  });
});

it("remembers distinct stored descriptions atomically and reapplies them on a new import", async () => {
  await signIn();
  const { amexCard } = await seedCards();
  await database.insert(schema.envelope).values([{ userId: await fixtureOwnerId(), id: "a", name: "Example A" }, { userId: await fixtureOwnerId(), id: "b", name: "Example B" }]);
  const form = new FormData();
  form.set("balance", "0");
  form.set("file", new File(["Date,Description,Amount\n11/05/2026,Example Shop,10\n11/05/2026,EXAMPLE   SHOP,20\n11/05/2026,Other Shop,10\n11/05/2026,,10"], "synthetic.csv"));
  expect(await loadRun(amexCard.id, form)).toEqual({ ok: true });
  const rows = (await database.select().from(schema.runRow)).sort((a,b) => a.position - b.position);
  for (const row of rows) await setRowOpen(amexCard.id, row.id, true);
  expect(await setRowEnvelope(amexCard.id, rows[0].id, "a")).toEqual({ ok: true });
  expect(await database.select().from(schema.payeeMapping)).toHaveLength(0);
  expect(await setRowsEnvelope(amexCard.id, [rows[1].id, rows[2].id], "a", false)).toEqual({ ok: true });
  expect(await database.select().from(schema.payeeMapping)).toHaveLength(0);
  expect(await setRowEnvelope(amexCard.id, rows[0].id, "a", true)).toEqual({ ok: true });
  expect(await database.select().from(schema.payeeMapping)).toMatchObject([{ text: "Example Shop", envelopeId: "a" }]);
  const owner = (await pool.query('select id from "user" where email = $1', ["owner@example.invalid"])).rows;
  expect((await pool.query("select distinct user_id as id from payee_mapping")).rows).toEqual(owner);
  const saved = await runSnapshot();
  expect(await setRowsEnvelope(amexCard.id, [rows[0].id, "nonexistent"], "b", true)).toEqual({ error: { kind: "not_found" } });
  expect(await runSnapshot()).toEqual(saved);
  expect(await database.select().from(schema.payeeMapping)).toMatchObject([{ text: "Example Shop", envelopeId: "a" }]);
  expect(await setRowsEnvelope(amexCard.id, rows.map((row) => row.id), "b", true)).toEqual({ ok: true });
  const mappings = (await database.select().from(schema.payeeMapping)).sort((a,b) => a.text.localeCompare(b.text));
  expect(mappings).toMatchObject([{ text: "Example Shop", envelopeId: "b" }, { text: "Other Shop", envelopeId: "b" }]);
  expect((await pool.query("select distinct user_id as id from payee_mapping")).rows).toEqual(owner);
  expect(await loadRun(amexCard.id, form)).toEqual({ ok: true });
  const reloaded = (await database.select().from(schema.runRow)).sort((a,b) => a.position - b.position);
  expect(reloaded.map(({ envelopeId, categorySource }) => [envelopeId, categorySource])).toEqual([
    ["b", "mapping"], ["b", "mapping"], ["b", "mapping"], [null, null],
  ]);
  await database.insert(schema.payeeMapping).values([
    { userId: await fixtureOwnerId(), id: "ambiguous1", text: "Blue", envelopeId: "a" },
    { userId: await fixtureOwnerId(), id: "ambiguous2", text: "Bird", envelopeId: "b" },
  ]);
  // An existing longer match is updated rather than replaced by a full description.
  await setRowOpen(amexCard.id, reloaded[2].id, true);
  expect(await setRowEnvelope(amexCard.id, reloaded[2].id, "a", true)).toEqual({ ok: true });
  expect((await database.select().from(schema.payeeMapping)).find((mapping) => mapping.text === "Other Shop")?.envelopeId).toBe("a");
  const tied = new FormData();
  tied.set("balance", "10");
  tied.set("file", new File(["Date,Description,Amount\n11/05/2026,Blue Bird,10"], "synthetic.csv"));
  expect(await loadRun(amexCard.id, tied)).toEqual({ ok: true });
  const [row] = await database.select().from(schema.runRow);
  expect(row.envelopeId).toBeNull();
  await setRowOpen(amexCard.id, row.id, true);
  expect(await setRowEnvelope(amexCard.id, row.id, "a", true)).toEqual({ ok: true });
  expect((await database.select().from(schema.payeeMapping)).find((mapping) => mapping.text === "Blue Bird")?.envelopeId).toBe("a");
});

it("keeps import assignments through reconcile and computes Split without closed rows", async () => {
  await signIn();
  const { amexCard } = await seedCards();
  await database.insert(schema.envelope).values([{ userId: await fixtureOwnerId(), id: "groceries", name: "Example groceries" }, { userId: await fixtureOwnerId(), id: "dining", name: "Example dining" }]);
  await database.insert(schema.payeeMapping).values([{ userId: await fixtureOwnerId(), id: "mapping", text: "Example shop", envelopeId: "groceries" }]);
  await database.insert(schema.transactionNote).values([{ userId: await fixtureOwnerId(), id: "note", text: "Example shop", amountCents: 2000, date: "2026-11-14", envelopeId: "dining" }]);
  const form = new FormData();
  form.set("balance", "30");
  form.set("file", new File(["Date,Description,Amount,Card Member\n11/13/2026,Example shop,10,FAKE_MEMBER\n11/14/2026,Example shop,20,FAKE_MEMBER\n11/15/2026,Example shop,99,FAKE_MEMBER"], "synthetic.csv"));
  expect(await loadRun(amexCard.id, form)).toEqual({ ok: true });
  const loaded = await getReconcile(amexCard.id);
  if (loaded?.kind !== "run") throw new Error("Expected run");
  expect(loaded.rows.every((row) => !row.open && row.envelopeId !== null)).toBe(true);
  expect((await getCardsHome())!.find((card) => card.id === amexCard.id)!.run).toMatchObject({
    balanceCents: 3000, openTotalCents: 0, differenceCents: 3000, step: "Reconcile",
  });
  for (const row of loaded.rows.filter((row) => row.amountCents !== 9900)) {
    expect(await setRowOpen(amexCard.id, row.id, true)).toEqual({ ok: true });
  }
  const categorized = await getCategorize(amexCard.id);
  if (categorized?.kind !== "run") throw new Error("Expected category snapshot");
  expect(categorized.run).toMatchObject({ openTotalCents: 3000, differenceCents: 0, step: "Split ready" });
  expect(categorized.rows.map((row) => row.categorySource)).toEqual(["note", "mapping"]);
  const split = await getSplit(amexCard.id);
  if (split?.kind !== "run") throw new Error("Expected split snapshot");
  expect(split.categories.map(({ id, amountCents }) => [id, amountCents])).toEqual([["dining", 2000], ["groceries", 1000]]);
  expect(split.totalCents).toBe(3000);
  const before = await runSnapshot();
  expect(JSON.stringify(before)).not.toContain("FAKE_MEMBER");
  form.set("file", new File(["Date,Description,Amount\n02/30/2026,Example shop,10"], "invalid.csv"));
  expect(await loadRun(amexCard.id, form)).toEqual({ error: { kind: "bad_row", row: 1 } });
  expect(await runSnapshot()).toEqual(before);
});

it("rolls back manual assignments if a remembered mapping cannot be stored", async () => {
  await signIn();
  const { amexCard } = await seedCards();
  await database.insert(schema.envelope).values({ userId: await fixtureOwnerId(), id: "category", name: "Example category" });
  const form = new FormData();
  form.set("balance", "30");
  form.set("file", new File(["Date,Description,Amount\n11/13/2026,Example pass,10\n11/14/2026,Example refused,20"], "synthetic.csv"));
  expect(await loadRun(amexCard.id, form)).toEqual({ ok: true });
  const rows = (await database.select().from(schema.runRow)).sort((a, b) => a.position - b.position);
  for (const row of rows) await setRowOpen(amexCard.id, row.id, true);
  const before = await runSnapshot();
  // Inject a failure only in the disposable test database, after the row
  // update and (in bulk) the first mapping insert have been attempted.
  await pool.query("ALTER TABLE payee_mapping ADD CONSTRAINT test_refuse_mapping CHECK (text <> 'Example refused')");
  try {
    await expect(setRowEnvelope(amexCard.id, rows[1].id, "category", true)).rejects.toThrow("Unable to save this category.");
    expect(await runSnapshot()).toEqual(before);
    expect(await database.select().from(schema.payeeMapping)).toEqual([]);
    await expect(setRowsEnvelope(amexCard.id, rows.map((row) => row.id), "category", true)).rejects.toThrow("Unable to save this category.");
    expect(await runSnapshot()).toEqual(before);
    expect(await database.select().from(schema.payeeMapping)).toEqual([]);
  } finally {
    await pool.query("ALTER TABLE payee_mapping DROP CONSTRAINT test_refuse_mapping");
  }
});

it("keeps the ledger and its logs intact through upload, reconciliation, split and reset", async () => {
  await signIn();
  const { amexCard } = await seedCards();
  await pool.query("insert into envelope (id, name, user_id) values ('category', 'Example category', $1)", [await fixtureOwnerId()]);
  expect(await ledger.addAccount({ name: "Example account", kind: "checking" })).toEqual({ ok: true });
  const [account] = (await ledger.getAccounts())!;
  expect(await ledger.addTransaction({
    accountId: account.id, kind: "income", date: "2026-12-21", payee: "Example", amountCents: 100,
    lines: [{ envelopeId: null, amountCents: 100 }], source: "manual",
  })).toMatchObject({ ok: true });
  async function snapshotLedger() {
    return Promise.all([ledger.getTransactions(), ledger.getChangeLog(), ledger.getBalances()]);
  }
  const ledgerBefore = await snapshotLedger();
  try {
    expect(await loadRun(amexCard.id, upload("amex-platinum"))).toEqual({ ok: true });
    const loaded = await getReconcile(amexCard.id);
    if (loaded?.kind !== "run") throw new Error("Expected run");
    const row = loaded.rows.find((item) => item.amountCents > 0)!;
    expect(await setRowOpen(amexCard.id, row.id, true)).toEqual({ ok: true });
    expect(await updateRunBalance(amexCard.id, (row.amountCents / 100).toFixed(2), loaded.run.id)).toEqual({ ok: true });
    expect(await setRowEnvelope(amexCard.id, row.id, "category")).toEqual({ ok: true });
    expect(await markRunDone(amexCard.id, loaded.run.id)).toEqual({ ok: true });
    expect(await snapshotLedger()).toEqual(ledgerBefore);
    expect(await resetRun(amexCard.id, loaded.run.id)).toEqual({ ok: true });
    expect(await database.select().from(schema.runRow)).toEqual([]);
    expect(await snapshotLedger()).toEqual(ledgerBefore);
  } finally {
    await pool.query('TRUNCATE "user", "folder", "card" CASCADE');
  }
});

describe("record split payment", () => {
  async function readyRun() {
    await signIn();
    const owner = await fixtureOwnerId();
    const { amexCard } = await seedCards();
    await pool.query(`insert into envelope (id, name, user_id) values ('charge', 'Charge category', $1), ('refund', 'Refund category', $1);
      `, [owner]);
    await pool.query("insert into budget_account (id, name, kind, user_id) values ('checking', 'Example checking', 'checking', $1), ('savings', 'Example savings', 'savings', $1), ('cash', 'Example cash', 'cash', $1)", [owner]);
    await pool.query("insert into tag (id, name, user_id) values ('default-tag', 'Default tag', $1), ('chosen-tag', 'Chosen tag', $1)", [owner]);
    await pool.query("update card set default_account_id = 'checking', default_tag_id = 'default-tag' where id = $1", [amexCard.id]);
    await pool.query("insert into run (id, card_id, balance_cents) values ('ready-run', $1, 700)", [amexCard.id]);
    await pool.query(`insert into run_row (id, run_id, position, date, description, amount_cents, open, envelope_id) values
      ('charge1', 'ready-run', 1, '2026-12-20', 'Example charge', 900, true, 'charge'),
      ('charge2', 'ready-run', 2, '2026-12-20', 'Example charge', 100, true, 'charge'),
      ('refund1', 'ready-run', 3, '2026-12-20', 'Example refund', -300, true, 'refund')`);
    return { cardId: amexCard.id, owner, runId: "ready-run", selection: { accountId: "savings", tagId: "chosen-tag", date: "2026-12-23" } };
  }

  it("records the signed category sums once, preserves defaults and Done, and permits recording after deletion", async () => {
    const { cardId, runId, selection } = await readyRun();
    const results = await Promise.all([recordPayment(cardId, runId, selection), recordPayment(cardId, runId, selection)]);
    expect(results.filter(result => result && "ok" in result)).toHaveLength(1);
    const [payment] = await database.select().from(schema.ledgerTransaction);
    expect(payment).toMatchObject({ accountId: "savings", tagId: "chosen-tag", date: selection.date, amountCents: -700, kind: "expense", source: "card_payment", payee: "Example Amex payment", cleared: false });
    expect(await database.select().from(schema.transactionLine)).toEqual(expect.arrayContaining([
      expect.objectContaining({ envelopeId: "charge", amountCents: -1000 }),
      expect.objectContaining({ envelopeId: "refund", amountCents: 300 }),
    ]));
    expect(await database.select().from(schema.transactionLine)).toHaveLength(2);
    expect(await database.select().from(schema.changeLog)).toEqual([expect.objectContaining({ entity: "transaction", entityId: payment.id, before: null })]);
    expect(await database.select().from(schema.run)).toEqual([expect.objectContaining({ recordedPaymentId: payment.id, doneAt: null })]);
    expect(await ledger.getCardDefaults(cardId)).toEqual({ accountId: "checking", tagId: "default-tag" });
    expect(await markRunDone(cardId, runId)).toEqual({ ok: true });
    const [done] = await database.select().from(schema.run);
    expect(done.doneAt).not.toBeNull();
    expect(await ledger.deleteTransaction(payment.id)).toEqual({ ok: true });
    expect(await database.select().from(schema.run)).toEqual([expect.objectContaining({ recordedPaymentId: null, doneAt: done.doneAt })]);
    expect(await recordPayment(cardId, runId, { ...selection, tagId: null })).toMatchObject({ ok: true });
    expect(await database.select().from(schema.run)).toEqual([expect.objectContaining({ doneAt: done.doneAt })]);
    expect(await database.select().from(schema.ledgerTransaction)).toEqual([expect.objectContaining({ tagId: null })]);
    const payments = await database.select().from(schema.ledgerTransaction);
    const lines = await database.select().from(schema.transactionLine);
    expect(await resetRun(cardId, runId)).toEqual({ ok: true });
    expect(await database.select().from(schema.ledgerTransaction)).toEqual(payments);
    expect(await database.select().from(schema.transactionLine)).toEqual(lines);
  });

  it("keeps exact run and category sums when intermediate amounts exceed the safe integer range", async () => {
    const { cardId, runId, selection } = await readyRun();
    await pool.query(`update run_row set amount_cents=9007199254740991 where id='charge1';
      update run_row set amount_cents=2 where id='charge2';
      update run_row set amount_cents=-9007199254740991, envelope_id='charge' where id='refund1';
      update run set balance_cents=2 where id='ready-run';`);
    const home = await getCardsHome();
    expect(home?.find(item => item.id === cardId)?.run).toMatchObject({ openTotalCents: 2, differenceCents: 0, step: "Split ready" });
    const snapshot = await getSplit(cardId);
    expect(snapshot).toMatchObject({ kind: "run", totalCents: 2, inLedgerRange: true, categories: [{ id: "charge", amountCents: 2 }] });
    expect(await recordPayment(cardId, runId, selection)).toMatchObject({ ok: true });
    expect(await database.select().from(schema.ledgerTransaction)).toEqual([expect.objectContaining({ amountCents: -2 })]);
    expect(await database.select().from(schema.transactionLine)).toEqual([expect.objectContaining({ envelopeId: "charge", amountCents: -2 })]);
  });

  it("preserves exact oversized displayed sums and refuses an out-of-range ledger line", async () => {
    const { cardId, runId, selection } = await readyRun();
    await pool.query(`update run_row set amount_cents=9007199254740991 where id='charge1';
      update run_row set amount_cents=2 where id='charge2';
      update run_row set amount_cents=-9007199254740991, open=false where id='refund1';
      update run set balance_cents=2 where id='ready-run';`);
    const home = await getCardsHome();
    expect(home?.find(item => item.id === cardId)?.run).toMatchObject({
      openTotalCents: BigInt("9007199254740993"), differenceCents: -9007199254740991, step: "Reconcile",
    });
    await pool.query("update run_row set open=true where id='refund1'");
    const snapshot = await getSplit(cardId);
    expect(snapshot).toMatchObject({
      totalCents: 2, inLedgerRange: false,
      categories: [{ id: "charge", amountCents: BigInt("9007199254740993") }, { id: "refund", amountCents: -9007199254740991 }],
    });
    expect(await recordPayment(cardId, runId, selection)).toEqual({ error: "A split amount is outside the supported ledger range." });
    expect(await database.select().from(schema.ledgerTransaction)).toEqual([]);
    expect(await database.select().from(schema.transactionLine)).toEqual([]);
    expect(await database.select().from(schema.changeLog)).toEqual([]);
    expect(await database.select().from(schema.run)).toEqual([expect.objectContaining({ recordedPaymentId: null })]);
  });

  it("refuses stale, incomplete, nonpositive, invalid and unauthorized selections without saving", async () => {
    const { cardId, runId, selection } = await readyRun();
    await pool.query(`insert into "user" (id, name, email) values ('other','Other','other@example.invalid');
      insert into budget_account (id, name, kind, user_id) values ('not-owned', 'Foreign checking', 'checking', 'other');
      insert into tag (id, name, user_id) values ('not-owned', 'Foreign tag', 'other');
      insert into card (id, name, format, user_id) values ('not-owned', 'Foreign card', 'amex', 'other');`);
    const before = await runSnapshot();
    expect(await recordPayment(cardId, "stale", selection)).toHaveProperty("error");
    expect(await recordPayment("not-owned", runId, selection)).toBeNull();
    expect(await recordPayment(cardId, runId, { ...selection, accountId: "cash" })).toHaveProperty("error");
    expect(await recordPayment(cardId, runId, { ...selection, accountId: "not-owned" })).toHaveProperty("error");
    expect(await recordPayment(cardId, runId, { ...selection, tagId: "not-owned" })).toBeNull();
    expect(await recordPayment(cardId, runId, { ...selection, date: "2026-02-30" })).toHaveProperty("error");
    expect(await runSnapshot()).toEqual(before);
    await pool.query("update run set balance_cents=701 where id='ready-run'");
    expect(await recordPayment(cardId, runId, selection)).toHaveProperty("error");
    await pool.query("update run set balance_cents=700 where id='ready-run'; update run_row set envelope_id=null where id='charge1'");
    expect(await recordPayment(cardId, runId, selection)).toHaveProperty("error");
    await pool.query("update run_row set envelope_id='charge', amount_cents= -100 where id='charge1'; update run set balance_cents=-300 where id='ready-run'");
    expect(await recordPayment(cardId, runId, selection)).toHaveProperty("error");
    state.headers = new Headers();
    expect(await recordPayment(cardId, runId, selection)).toBeNull();
    expect(await database.select().from(schema.ledgerTransaction)).toEqual([]);
    expect(await database.select().from(schema.changeLog)).toEqual([]);
  });

  it("rolls back payment, lines and log when linking fails, and leaves the payment after replacement", async () => {
    const { cardId, runId, selection } = await readyRun();
    await pool.query("alter table run add constraint test_link_failure check (recorded_payment_id is null)");
    try {
      await expect(recordPayment(cardId, runId, selection)).rejects.toThrow("Unable to record this payment.");
      expect(await database.select().from(schema.ledgerTransaction)).toEqual([]);
      expect(await database.select().from(schema.transactionLine)).toEqual([]);
      expect(await database.select().from(schema.changeLog)).toEqual([]);
    } finally {
      await pool.query("alter table run drop constraint test_link_failure");
    }
    expect(await recordPayment(cardId, runId, selection)).toMatchObject({ ok: true });
    const payments = await database.select().from(schema.ledgerTransaction);
    const lines = await database.select().from(schema.transactionLine);
    expect(await loadRun(cardId, upload("amex-platinum"))).toEqual({ ok: true });
    expect(await database.select().from(schema.run)).toEqual([expect.objectContaining({ recordedPaymentId: null })]);
    expect(await database.select().from(schema.ledgerTransaction)).toEqual(payments);
    expect(await database.select().from(schema.transactionLine)).toEqual(lines);
    const replacement = await getReconcile(cardId);
    if (replacement?.kind !== "run") throw new Error("Expected replacement run");
    const charge = replacement.rows.find(row => row.amountCents > 0)!;
    expect(await setRowOpen(cardId, charge.id, true)).toEqual({ ok: true });
    expect(await updateRunBalance(cardId, (charge.amountCents / 100).toFixed(2), replacement.run.id)).toEqual({ ok: true });
    expect(await setRowEnvelope(cardId, charge.id, "charge")).toEqual({ ok: true });
    expect(await recordPayment(cardId, replacement.run.id, selection)).toMatchObject({ ok: true });
    expect(await database.select().from(schema.ledgerTransaction)).toHaveLength(2);
  });
});
