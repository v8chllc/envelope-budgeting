import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { PgDialect } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { afterAll, expect, it } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";

const pool = new Pool({ connectionString: localTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
const db = drizzle(pool);
const config = { migrationsFolder: "drizzle" };
const migrations = readMigrationFiles(config);

async function resetSchema() {
  await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public");
}

afterAll(async () => {
  try {
    await resetSchema();
    await migrate(db, config);
  } finally {
    await pool.end();
  }
});

it("migrates a populated prior deployment and lets its legacy writer finish before changing schema", async () => {
  await resetSchema();
  await new PgDialect().migrate(migrations.slice(0, 6), db._.session as unknown as Parameters<PgDialect["migrate"]>[1], config);
  await pool.query(`
    insert into "user" (id, name, email) values ('owner','Example','owner@example.invalid');
    insert into folder (id, name, user_id) values ('folder', 'Home', 'owner');
    insert into envelope (id, name, folder_id, user_id) values ('category', 'Food', 'folder', 'owner');
    insert into card (id, name, format, user_id) values ('card', 'Example card', 'amex', 'owner');
    insert into run (id, card_id, balance_cents) values ('run', 'card', 100);
    insert into run_row (id, run_id, position, date, description, amount_cents, open, envelope_id)
      values ('row', 'run', 1, '2026-12-21', 'Example shop', 100, true, 'category');
    insert into payee_mapping (id, text, envelope_id, user_id) values ('mapping', 'Example shop', 'category', 'owner');
    insert into transaction_note (id, text, envelope_id, amount_cents, date, user_id)
      values ('note', 'Example shop', 'category', 100, '2026-12-21', 'owner');
  `);
  const queries = [
    "select id, name, user_id, format from card order by id",
    "select * from folder order by id",
    "select * from envelope order by id",
    "select id, card_id, uploaded_at, balance_cents, done_at from run order by id",
    "select * from run_row order by id",
    "select * from payee_mapping order by id",
    "select * from transaction_note order by id",
  ];
  const writer = await pool.connect();
  let migration: Promise<void> | undefined;
  const priorRows: unknown[][] = [];
  try {
    await writer.query("BEGIN");
    await writer.query("select pg_advisory_xact_lock(169883, 2)");
    await writer.query("select id from card where id = 'card'");
    migration = migrate(db, config);
    await expect.poll(async () => {
      const result = await pool.query(`select count(*)::int as waiting from pg_locks
        where locktype = 'advisory' and classid = 169883 and objid = 2 and not granted`);
      return result.rows[0].waiting;
    }).toBe(1);
    await writer.query("update card set name = 'Changed example card' where id = 'card'");
    for (const query of queries) priorRows.push((await writer.query(query)).rows);
    await writer.query("COMMIT");
  } finally {
    await writer.query("ROLLBACK");
    writer.release();
    await migration;
  }
  expect(await Promise.all(queries.map(async (query) => (await pool.query(query)).rows))).toEqual(priorRows);
  expect((await pool.query("select default_account_id, default_tag_id from card")).rows).toEqual([{ default_account_id: null, default_tag_id: null }]);
  for (const table of ["budget_account", "tag", "category_tag", "ledger_transaction", "transaction_line", "import_batch", "change_log"]) {
    expect((await pool.query(`select count(*)::int as count from ${table}`)).rows).toEqual([{ count: 0 }]);
  }
  // Old code can still create a card and use the same run workflow.
  await pool.query(`
    insert into card (id, name, format, user_id) values ('old-client', 'Another example', 'chase', 'owner');
    insert into run (id, card_id, balance_cents) values ('old-run', 'old-client', 0);
    delete from card where id = 'old-client';
  `);
  expect((await pool.query("select id from run where id = 'old-run'")).rows).toEqual([]);
});


it("adds an empty payment link to existing runs without changing the prior deployment's writes", async () => {
  await resetSchema();
  await new PgDialect().migrate(migrations.slice(0, 12), db._.session as unknown as Parameters<PgDialect["migrate"]>[1], config);
  await pool.query(`insert into "user" (id, name, email) values ('owner','Example','owner@example.invalid');
    insert into card (id, name, format, user_id) values ('card','Example card','amex','owner');
    insert into run (id, card_id, balance_cents, done_at) values ('run','card',100,now());`);
  const before = (await pool.query("select * from run")).rows;
  await migrate(db, config);
  expect((await pool.query("select * from run")).rows).toEqual(before.map(row => ({ ...row, recorded_payment_id: null })));
  await pool.query("update run set balance_cents = 200 where id = 'run'");
  expect((await pool.query("select balance_cents, recorded_payment_id from run")).rows).toEqual([{ balance_cents: "200", recorded_payment_id: null }]);
});

it("adds fills to a populated prior deployment without changing its ledger or breaking old writes", async () => {
  await resetSchema();
  await new PgDialect().migrate(migrations.slice(0, 13), db._.session as unknown as Parameters<PgDialect["migrate"]>[1], config);
  await pool.query(`
    insert into "user" (id, name, email) values ('owner','Example','owner@example.invalid');
    insert into envelope (id, user_id, name) values ('food','owner','Food');
    insert into budget_account (id, user_id, name, kind) values ('bank','owner','Checking','checking');
    insert into ledger_transaction (id, user_id, account_id, kind, date, payee, amount_cents, source)
      values ('deposit','owner','bank','income','2026-12-21','Example',1000,'manual');
    insert into transaction_line (transaction_id,position,envelope_id,amount_cents) values ('deposit',0,null,1000);
    insert into change_log (id,user_id,actor_kind,actor_id,entity,entity_id)
      values ('old-log','owner','user','owner','transaction','deposit');
  `);
  const tables = ["envelope", "budget_account", "ledger_transaction", "transaction_line", "change_log"];
  const before = await Promise.all(tables.map(async (table) => (await pool.query(`select * from ${table}`)).rows));
  await migrate(db, config);
  expect(await Promise.all(tables.map(async (table) => (await pool.query(`select * from ${table}`)).rows))).toEqual(
    before.map((rows, index) => tables[index] === "budget_account" ? rows.map(row => ({ ...row, minimum_balance_cents: null })) : rows),
  );
  for (const table of ["fill", "fill_line", "budget_setting"]) {
    expect((await pool.query(`select count(*)::int as count from ${table}`)).rows).toEqual([{ count: 0 }]);
  }
  await pool.query(`
    update ledger_transaction set payee = 'Changed example' where id = 'deposit';
    insert into change_log (id,user_id,actor_kind,actor_id,entity,entity_id)
      values ('new-log','owner','user','owner','transaction','deposit');
    delete from envelope where id = 'food';
    delete from ledger_transaction where id = 'deposit';
  `);
  expect((await pool.query("select count(*)::int as count from change_log")).rows).toEqual([{ count: 2 }]);
});

it("widens the audit constraint on a populated preceding schema and preserves old writes", async () => {
  await resetSchema();
  await new PgDialect().migrate(migrations.slice(0, 14), db._.session as unknown as Parameters<PgDialect["migrate"]>[1], config);
  await pool.query(`
    insert into "user" (id, name, email) values ('owner','Example','owner@example.invalid');
    insert into folder (id, name, user_id) values ('folder','Example folder','owner');
    insert into change_log (id,user_id,actor_kind,actor_id,entity,entity_id)
      values ('old-log','owner','user','owner','tag','tag');
  `);
  const before = (await pool.query("select * from change_log")).rows;
  await migrate(db, config);
  expect((await pool.query("select * from change_log")).rows).toEqual(before);
  await pool.query(`
    update folder set name = 'Renamed' where id = 'folder';
    insert into change_log (id,user_id,actor_kind,actor_id,entity,entity_id)
      values ('legacy','owner','user','owner','tag','tag'),
        ('folder-log','owner','user','owner','folder','folder'),
        ('category-log','owner','user','owner','envelope','category'),
        ('merge-log','owner','user','owner','envelope_merge','category');
  `);
  expect((await pool.query("select count(*)::int as count from change_log")).rows).toEqual([{ count: 5 }]);
  await expect(pool.query("delete from change_log")).rejects.toThrow("append-only");
  await expect(pool.query("update change_log set actor_id = 'another'")).rejects.toThrow("append-only");
});


it("adds a nullable minimum to existing accounts while preserving legacy account writes", async () => {
  await resetSchema();
  await new PgDialect().migrate(migrations.slice(0, 15), db._.session as unknown as Parameters<PgDialect["migrate"]>[1], config);
  await pool.query(`
    insert into "user" (id, name, email) values ('owner','Example','owner@example.invalid');
    insert into budget_account (id, user_id, name, kind) values ('bank','owner','Checking','checking');
  `);
  const before = (await pool.query("select * from budget_account")).rows;
  await migrate(db, config);
  expect((await pool.query("select * from budget_account")).rows).toEqual(before.map(row => ({ ...row, minimum_balance_cents: null })));
  await pool.query(`
    update budget_account set minimum_balance_cents = 1000 where id = 'bank';
    update budget_account set name = 'Renamed' where id = 'bank';
    insert into budget_account (id, user_id, name, kind) values ('cash','owner','Cash','cash');
  `);
  expect((await pool.query("select id, name, minimum_balance_cents from budget_account order by id")).rows).toEqual([
    { id: "bank", name: "Renamed", minimum_balance_cents: "1000" },
    { id: "cash", name: "Cash", minimum_balance_cents: null },
  ]);
});
