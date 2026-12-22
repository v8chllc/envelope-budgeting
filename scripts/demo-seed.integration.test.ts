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

async function seed(overrides: Record<string, string> = {}) {
  try {
    const result = await exec(process.execPath, ["--conditions=react-server", "--import", "tsx", "scripts/seed-demo.mts"], {
      env: { ...syntheticServerEnv(databaseUrl), ...overrides },
    });
    return { code: 0, stderr: result.stderr };
  } catch (error) {
    const failure = error as { code: number; stderr: string };
    return { code: failure.code, stderr: failure.stderr };
  }
}

async function snapshot() {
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

afterAll(async () => {
  await pool.query("TRUNCATE run_row, run, card, payee_mapping, transaction_note, envelope, folder, category_tag, transaction_line");
  await pool.end();
});

it("replaces the budget with the same synthetic data and all four card states on every seed", async () => {
  expect(await seed()).toEqual({ code: 0, stderr: "" });
  const first = await snapshot();
  expect(first).toEqual([
    [{ name: "Food" }, { name: "Home" }],
    [{ name: "Dining" }, { name: "Groceries" }, { name: "Supplies" }, { name: "Travel" }],
    [
      { name: "Demo Categorize", step: "Categorize" }, { name: "Demo Done", step: "Done" },
      { name: "Demo Reconcile", step: "Reconcile" }, { name: "Demo Upload", step: "Upload" },
    ],
    [{ text: "Example Cafe" }, { text: "Example Market" }],
    [{ text: "Example Cafe" }, { text: "Example Market" }],
    [{ count: 6 }],
  ]);
  await pool.query("insert into card (id, name, format) values ('extra', 'Example extra', 'amex')");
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
  for (const table of ["folder", "envelope", "card", "payee_mapping", "transaction_note"]) {
    expect((await pool.query(`select distinct user_id as id from ${table}`)).rows).toEqual(owners);
  }
  expect(await seed()).toEqual({ code: 0, stderr: "" });
  expect((await pool.query('select id from "user" where email = $1', ["owner@example.invalid"])).rows).toEqual(owners);
});

it("refuses to replace a demo budget with ledger-linked categories", async () => {
  expect(await seed()).toEqual({ code: 0, stderr: "" });
  await pool.query(`insert into tag (id, user_id, name)
    select 'demo-tag', id, 'Example tag' from "user" where email = 'owner@example.invalid';
    insert into category_tag (tag_id, envelope_id)
    select 'demo-tag', id from envelope where name = 'Groceries'`);
  const before = await snapshot();
  const links = await pool.query("select * from category_tag");
  try {
    expect((await seed()).code).toBe(1);
    expect(await snapshot()).toEqual(before);
    expect((await pool.query("select * from category_tag")).rows).toEqual(links.rows);
  } finally {
    await pool.query("delete from category_tag where tag_id = 'demo-tag'; delete from tag where id = 'demo-tag'");
  }
});
