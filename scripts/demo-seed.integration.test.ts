import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Pool } from "pg";
import { afterAll, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../tests/support/local-test-db";
import { syntheticServerEnv } from "../tests/support/browser-env";
import { clearAmbientPgSettings, demoDatabaseUrl } from "./demo-database";

vi.mock("server-only", () => ({}));
const { getDatabase } = vi.hoisted(() => ({
  getDatabase: vi.fn(() => { throw new Error("Unexpected database access"); }),
}));
// Prevent any real connection even if the direct-call guard regresses.
vi.mock("../src/server/database", () => ({ getDatabase }));

const databaseUrl = demoDatabaseUrl(localTestDatabaseUrl(process.env.TEST_DATABASE_URL));
clearAmbientPgSettings();
const pool = new Pool({ connectionString: databaseUrl });
const exec = promisify(execFile);

async function seed(overrides: Record<string, string> = {}, args: string[] = []) {
  try {
    const result = await exec(process.execPath, ["--conditions=react-server", "--import", "tsx", "scripts/seed-demo.mts", ...args], {
      env: { ...syntheticServerEnv(databaseUrl), ...overrides },
    });
    // Never expose unexpected stdout/stderr in test diagnostics.
    if (result.stdout !== "Created demo budget.\n" || result.stderr !== "") {
      return { code: 0, stderr: "Unexpected seed output." };
    }
    return { code: 0, stderr: "" };
  } catch (error) {
    const failure = error as { code: number; stderr: string };
    return { code: failure.code, stderr: failure.stderr };
  }
}

async function cardSnapshot() {
  const queries = [
    "select name from folder order by name",
    "select name from envelope order by name",
    `select card.name, case when run.id is null then 'Upload'
      when run.balance_cents <> coalesce(sum(run_row.amount_cents) filter (where run_row.open), 0) then 'Reconcile'
      when count(*) filter (where run_row.open and run_row.envelope_id is null) > 0 then 'Categorize'
      when run.done_at is not null then 'Done' else 'Split ready' end as step
      from card left join run on run.card_id = card.id left join run_row on run_row.run_id = run.id
      group by card.name, run.id order by card.name`,
    "select text from payee_mapping order by text",
    "select text from transaction_note order by text",
    "select count(*)::int as count from run_row",
  ];
  return Promise.all(queries.map(async (query) => (await pool.query(query)).rows));
}

async function ledgerSnapshot() {
  const ids = new Map<string, string>();
  for (const [table, field] of [
    ["folder", "name"], ["envelope", "name"], ["card", "name"], ["budget_account", "name"],
    ["tag", "name"], ["ledger_transaction", "payee"], ["fill", "name"],
  ]) {
    for (const row of (await pool.query(`select id, ${field} as label from ${table}`)).rows) {
      ids.set(row.id, `${table}:${row.label}`);
    }
  }
  for (const [index, row] of (await pool.query("select id from import_batch order by created_at, id")).rows.entries()) {
    ids.set(row.id, `batch:${index + 1}`);
  }
  function normalize(value: unknown): unknown {
    if (typeof value === "string") {
      if (ids.has(value)) return ids.get(value);
      // Category-tag log identities contain a serialized pair of generated IDs.
      if (value.startsWith('["')) return JSON.stringify(normalize(JSON.parse(value)));
      return value;
    }
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value)
        .filter(([key]) => key !== "createdAt")
        .map(([key, item]) => [key, normalize(item)]));
    }
    return value;
  }
  const content = [
    "select name, kind, tag_id from budget_account order by name",
    "select name from tag order by name",
    "select envelope_id, tag_id from category_tag",
    "select envelope_id, effective_date, amount_cents, cadence, due_date, start_date from envelope_target",
    "select name, format, default_account_id, default_tag_id from card order by name",
    "select id, account_id, other_account_id, kind, date, payee, amount_cents, cleared, notes, tag_id, source, source_id, batch_id from ledger_transaction order by payee",
    "select transaction_id, position, envelope_id, amount_cents from transaction_line",
    "select id, undo_blocked, undone_at is not null as undone from import_batch",
    "select id, name, date, deposit_id from fill",
    "select fill_id, envelope_id, amount_cents from fill_line",
    "select user_id, fills_per_month from budget_setting",
    "select actor_kind, actor_id, entity, entity_id, batch_id, before, after from change_log",
    "select name, parent_folder_id from folder order by name",
    "select name, folder_id from envelope order by name",
    "select text, envelope_id from payee_mapping order by text",
    "select text, envelope_id, date, amount_cents from transaction_note order by text",
    "select card_id, balance_cents, done_at is not null as done from run",
    "select run.card_id, position, date, description, amount_cents, open, envelope_id, category_source from run_row join run on run.id = run_row.run_id",
  ];
  return Promise.all(content.map(async (query) => {
    const rows = (await pool.query(query)).rows.map(normalize);
    return rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }));
}

async function snapshot() {
  return { cards: await cardSnapshot(), ledger: await ledgerSnapshot() };
}

afterAll(async () => {
  await pool.query("TRUNCATE fill_line, fill, budget_setting, change_log, transaction_line, ledger_transaction, import_batch, category_tag, run_row, run, card, payee_mapping, transaction_note, envelope_target, envelope, folder, budget_account, tag");
  await pool.end();
});

it("replaces the budget with the same synthetic data and all five card states on every seed", async () => {
  expect(await seed()).toEqual({ code: 0, stderr: "" });
  const first = await snapshot();
  expect(await cardSnapshot()).toEqual([
    [{ name: "Food" }, { name: "Home" }],
    [{ name: "Dining" }, { name: "Groceries" }, { name: "Supplies" }, { name: "Travel" }],
    [
      { name: "Demo Categorize", step: "Categorize" }, { name: "Demo Done", step: "Done" },
      { name: "Demo Reconcile", step: "Reconcile" }, { name: "Demo Split", step: "Split ready" }, { name: "Demo Upload", step: "Upload" },
    ],
    [{ text: "Example Cafe" }, { text: "Example Market" }],
    [{ text: "Example Cafe" }, { text: "Example Market" }],
    [{ count: 8 }],
  ]);
  const accounts = await pool.query("select name, kind from budget_account order by name");
  expect(accounts.rows).toEqual([
    { name: "Business Checking", kind: "checking" }, { name: "Cash", kind: "cash" },
    { name: "Everyday Checking", kind: "checking" },
  ]);
  expect((await pool.query("select name from tag order by name")).rows).toEqual([{ name: "biz" }, { name: "personal" }]);
  expect((await pool.query("select count(*)::int as count from card where default_account_id is not null and default_tag_id is not null")).rows).toEqual([{ count: 5 }]);
  expect((await pool.query('select budget_account.kind, budget_account.name as account, tag.name as tag, run.recorded_payment_id from card join run on run.card_id = card.id join budget_account on budget_account.id = card.default_account_id join tag on tag.id = card.default_tag_id where card.name = \'Demo Split\'')).rows).toEqual([{ kind: "checking", account: "Everyday Checking", tag: "personal", recorded_payment_id: null }]);
  expect((await pool.query("select kind, count(*)::int as count from ledger_transaction group by kind order by kind")).rows).toEqual([
    { kind: "adjustment", count: 1 }, { kind: "expense", count: 4 }, { kind: "income", count: 1 }, { kind: "transfer", count: 1 },
  ]);
  expect((await pool.query(`select e.name, t.cadence, t.amount_cents::int as cents, t.due_date::text as due_date
    from envelope e left join envelope_target t on t.envelope_id = e.id order by e.name`)).rows).toEqual([
    { name: "Dining", cadence: "goal", cents: 20000, due_date: "2020-12-31" },
    { name: "Groceries", cadence: "monthly", cents: 20000, due_date: "2026-12-31" },
    { name: "Supplies", cadence: "quarterly", cents: 25000, due_date: null },
    { name: "Travel", cadence: null, cents: null, due_date: null },
  ]);
  expect((await pool.query("select count(*)::int as count from import_batch")).rows).toEqual([{ count: 1 }]);
  expect((await pool.query("select count(*)::int as count from ledger_transaction where batch_id is not null")).rows).toEqual([{ count: 3 }]);
  expect((await pool.query(`select f.name, f.deposit_id, e.name as envelope, l.amount_cents::int as cents
    from fill f join fill_line l on f.id = l.fill_id join envelope e on l.envelope_id = e.id`)).rows).toEqual([
    { name: "Example earlier fill", deposit_id: null, envelope: "Supplies", cents: 1200 },
  ]);
  expect((await pool.query(`select t.payee from ledger_transaction t left join fill f on f.deposit_id = t.id
    where t.kind = 'income' and f.id is null`)).rows).toEqual([{ payee: "Example Consulting" }]);
  expect((await pool.query("select count(*)::int as count from change_log")).rows[0].count).toBeGreaterThan(0);
  await pool.query(`insert into card (id, name, format, user_id) select 'extra', 'Example extra', 'amex', id from "user" where email = 'owner@example.invalid'`);
  expect(await seed({ PGHOST: "invalid", PGDATABASE: "wrong", PGPORT: "1" })).toEqual({ code: 0, stderr: "" });
  expect(await snapshot()).toEqual(first);
});

it.each([
  ["postgresql://synthetic:synthetic@remote.example.invalid/envelope_budgeting_test", "loopback host"],
  ["postgresql://synthetic:synthetic@127.0.0.1/other", "name envelope_budgeting_dev or envelope_budgeting_test"],
  [databaseUrl + "?host=remote.example.invalid", "without query parameters"],
])("refuses unsafe database targets without writing", async (target, reason) => {
  expect(await seed()).toEqual({ code: 0, stderr: "" });
  const before = await snapshot();
  const result = await seed({ DATABASE_URL: target });
  expect(result.code).toBe(1);
  expect(result.stderr).toContain(reason);
  expect(await snapshot()).toEqual(before);
});

it.each([
  ["postgresql://synthetic:synthetic@remote.example.invalid/envelope_budgeting_test", "loopback host"],
  ["postgresql://synthetic:synthetic@127.0.0.1/other", "name envelope_budgeting_dev or envelope_budgeting_test"],
])("refuses a direct call using an unsafe cached database target", async (target, reason) => {
  expect(await seed()).toEqual({ code: 0, stderr: "" });
  const before = await snapshot();
  vi.resetModules();
  getDatabase.mockClear();
  for (const [key, value] of Object.entries(syntheticServerEnv(target))) {
    vi.stubEnv(key, value);
  }
  try {
    const { getServerConfig } = await import("../src/server/env");
    expect(getServerConfig().DATABASE_URL).toBe(target);
    // Changing the ambient URL cannot make the cached connection target safe.
    vi.stubEnv("DATABASE_URL", databaseUrl);
    const { seedDemo } = await import("./demo-seed");
    await expect(seedDemo()).rejects.toThrow(reason);
    expect(getDatabase).not.toHaveBeenCalled();
    expect(await snapshot()).toEqual(before);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("creates and reuses the synthetic allowlisted owner for all demo rows", async () => {
  await pool.query('TRUNCATE "user" CASCADE');
  expect(await seed()).toEqual({ code: 0, stderr: "" });
  const owners = (await pool.query('select id from "user" where email = $1', ["owner@example.invalid"])).rows;
  expect(owners).toHaveLength(1);
  for (const table of ["folder", "envelope", "card", "payee_mapping", "transaction_note", "budget_account", "tag", "ledger_transaction", "import_batch", "fill", "change_log"]) {
    expect((await pool.query(`select distinct user_id as id from ${table}`)).rows).toEqual(owners);
  }
  expect(await seed()).toEqual({ code: 0, stderr: "" });
  expect((await pool.query('select id from "user" where email = $1', ["owner@example.invalid"])).rows).toEqual(owners);
});

it("replaces existing ledger-linked data and change log while preserving authentication", async () => {
  expect(await seed()).toEqual({ code: 0, stderr: "" });
  const first = await snapshot();
  await pool.query(`insert into tag (id, user_id, name)
    select 'extra-tag', id, 'Extra synthetic tag' from "user" where email = 'owner@example.invalid';
    insert into category_tag (tag_id, envelope_id)
    select 'extra-tag', id from envelope where name = 'Groceries';
    insert into change_log (id, user_id, actor_kind, actor_id, entity, entity_id, after)
    select 'extra-log', id, 'system', 'test', 'tag', 'extra-tag', '{"name":"Extra synthetic tag"}'
      from "user" where email = 'owner@example.invalid';
    insert into session (id, user_id, token, expires_at, updated_at)
    select 'demo-seed-session', id, 'synthetic-test-session', now() + interval '1 day', now()
      from "user" where email = 'owner@example.invalid'`);
  try {
    expect(await seed()).toEqual({ code: 0, stderr: "" });
    expect(await snapshot()).toEqual(first);
    expect((await pool.query("select id from session where id = 'demo-seed-session'")).rows).toEqual([{ id: "demo-seed-session" }]);
    expect((await pool.query("select id from change_log where id = 'extra-log'")).rows).toEqual([]);
  } finally {
    await pool.query("delete from session where id = 'demo-seed-session'");
  }
});

async function ownerKeyHash() {
  const result = await pool.query<{ key_hash: string }>(`
    SELECT key_hash FROM mcp_key JOIN "user" ON mcp_key.user_id = "user".id
    WHERE "user".email = 'owner@example.invalid'
  `);
  return result.rows[0]?.key_hash ?? null;
}

it("creates a fresh hashed key silently, and --without-key removes only the demo owner's key", async () => {
  expect(await seed()).toEqual({ code: 0, stderr: "" });
  const first = await ownerKeyHash();
  expect(first !== null && /^[0-9a-f]{64}$/.test(first)).toBe(true);
  expect(await seed()).toEqual({ code: 0, stderr: "" });
  const second = await ownerKeyHash();
  expect(second !== null && /^[0-9a-f]{64}$/.test(second) && second !== first).toBe(true);

  const otherHash = createHash("sha256").update(randomBytes(32)).digest("hex");
  await pool.query(`INSERT INTO "user" (id, name, email) VALUES ('other-demo-test', 'Other synthetic owner', 'other-demo@example.invalid')`);
  await pool.query("INSERT INTO mcp_key (id, user_id, key_hash) VALUES ('other-demo-key', 'other-demo-test', $1)", [otherHash]);
  try {
    expect(await seed({}, ["--without-key"])).toEqual({ code: 0, stderr: "" });
    expect(await ownerKeyHash() === null).toBe(true);
    const { rows } = await pool.query<{ key_hash: string }>("SELECT key_hash FROM mcp_key WHERE user_id = 'other-demo-test'");
    expect(rows.length === 1 && rows[0].key_hash === otherHash).toBe(true);
    expect(await seed()).toEqual({ code: 0, stderr: "" });
    expect(await ownerKeyHash() !== null).toBe(true);
  } finally {
    await pool.query(`DELETE FROM "user" WHERE id = 'other-demo-test'`);
  }
});

it("rejects unknown seed options before changing credentials or the budget", async () => {
  expect(await seed()).toEqual({ code: 0, stderr: "" });
  const before = await snapshot();
  const hash = await ownerKeyHash();
  const result = await seed({}, ["--unknown"]);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("Usage:");
  expect(await snapshot()).toEqual(before);
  expect(await ownerKeyHash() === hash).toBe(true);
});
