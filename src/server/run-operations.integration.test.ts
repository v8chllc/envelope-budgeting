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
import { getCardsHome, getReconcile, loadRun, setRowOpen, updateRunBalance } from "./run-operations";
import { amex } from "../lib/transformers/amex";
import { chase } from "../lib/transformers/chase";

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
    await database.insert(schema.envelope).values({ id: "category", name: "Example" });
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
});
