import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { PgDialect } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { afterAll, beforeEach, expect, it } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";

const pool = new Pool({ connectionString: localTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
const db = drizzle(pool);
const config = { migrationsFolder: "drizzle" };
const migrations = readMigrationFiles(config).slice(0, 6);
const migrateOwnership = () => new PgDialect().migrate(migrations, db._.session as unknown as Parameters<PgDialect["migrate"]>[1], config);
const tables = ["folder", "envelope", "card", "payee_mapping", "transaction_note"];

async function resetSchema() {
  await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public");
}

beforeEach(async () => {
  await resetSchema();
  await new PgDialect().migrate(migrations.slice(0, -1), db._.session as unknown as Parameters<PgDialect["migrate"]>[1], config);
  await pool.query(`
    insert into folder (id, name) values ('folder', 'Home');
    insert into envelope (id, name, folder_id) values ('category', 'Food', 'folder');
    insert into card (id, name, format) values ('card', 'Card', 'amex');
    insert into payee_mapping (id, text, envelope_id) values ('mapping', 'Shop', 'category');
    insert into transaction_note (id, text, envelope_id, amount_cents, date)
      values ('note', 'Shop', 'category', 1000, '2026-12-01');
  `);
});

afterAll(async () => {
  try {
    await resetSchema();
    await migrate(db, config);
  } finally {
    await pool.end();
  }
});

async function addUser(id: string) {
  await pool.query('insert into "user" (id, name, email) values ($1, $1, $2)', [id, id + "@example.invalid"]);
}

async function snapshot() {
  const data = await Promise.all(tables.map(async (table) => (await pool.query(`select * from ${table} order by id`)).rows));
  const columns = (await pool.query("select table_name, column_name from information_schema.columns where table_schema = 'public' order by table_name, column_name")).rows;
  const indexes = (await pool.query("select indexname, indexdef from pg_indexes where schemaname = 'public' order by indexname")).rows;
  const journal = (await pool.query("select * from drizzle.__drizzle_migrations order by id")).rows;
  return { data, columns, indexes, journal };
}

it("backfills every existing row, rejects unknown users and accepts legacy writes", async () => {
  await addUser("owner");
  await migrateOwnership();
  for (const table of tables) {
    expect((await pool.query(`select user_id from ${table}`)).rows).toEqual([{ user_id: "owner" }]);
    await expect(pool.query(`update ${table} set user_id = 'missing'`)).rejects.toMatchObject({ code: "23503" });
  }
  await expect(pool.query('delete from "user" where id = $1', ["owner"])).rejects.toMatchObject({ code: "23503" });
  await pool.query(`
    insert into folder (id, name) values ('legacy-folder', 'Legacy');
    insert into envelope (id, name) values ('legacy-category', 'Legacy');
    insert into card (id, name, format) values ('legacy-card', 'Legacy', 'amex');
    insert into payee_mapping (id, text, envelope_id) values ('legacy-mapping', 'Legacy', 'legacy-category');
    insert into transaction_note (id, text, envelope_id, amount_cents, date)
      values ('legacy-note', 'Legacy', 'legacy-category', 1000, '2026-12-01');
  `);
  for (const table of tables) {
    expect((await pool.query(`select count(*)::int as count from ${table} where user_id is null`)).rows).toEqual([{ count: 1 }]);
  }
});

it.each([0, 2])("rolls back schema, data and migration journal with %s users", async (count) => {
  for (let i = 0; i < count; i++) await addUser("owner" + i);
  const before = await snapshot();
  await expect(migrateOwnership()).rejects.toMatchObject({
    cause: { message: `Budget ownership backfill requires exactly one user; found ${count}` },
  });
  expect(await snapshot()).toEqual(before);
});

it("waits for a legacy budget writer before acquiring table locks", async () => {
  await addUser("owner");
  const writer = await pool.connect();
  let migration: Promise<void> | undefined;
  try {
    await writer.query("BEGIN");
    await writer.query("select pg_advisory_xact_lock(169883, 2)");
    await writer.query("select id from folder where id = 'folder'");
    migration = migrateOwnership();
    // Observe the waiting migration before allowing the legacy category write.
    await expect.poll(async () => {
      const result = await pool.query(`
        select count(*)::int as waiting from pg_locks
        where locktype = 'advisory' and classid = 169883 and objid = 2 and not granted
      `);
      return result.rows[0].waiting;
    }).toBe(1);
    await writer.query("insert into envelope (id, name, folder_id) values ('concurrent', 'Concurrent', 'folder')");
    await writer.query("COMMIT");
  } finally {
    await writer.query("ROLLBACK");
    writer.release();
    await migration;
  }
  expect((await pool.query("select user_id from envelope where id = 'concurrent'")).rows).toEqual([{ user_id: "owner" }]);
});

it.each(["folder", "payee_mapping", "transaction_note", "card"])("lets a legacy reader of %s finish its category snapshot", async (firstTable) => {
  await addUser("owner");
  const reader = await pool.connect();
  let migration: Promise<void> | undefined;
  try {
    await reader.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await reader.query("SET LOCAL lock_timeout = '1s'");
    await reader.query(`select id from "${firstTable}"`);
    migration = migrateOwnership();
    await expect.poll(async () => {
      const result = await pool.query(`
        select count(*)::int as waiting from pg_locks
        where locktype = 'relation' and relation = $1::regclass
          and mode = 'AccessExclusiveLock' and not granted
      `, [firstTable]);
      return result.rows[0].waiting;
    }).toBe(1);
    await reader.query("select id from folder");
    await reader.query("select id from envelope");
    await reader.query("COMMIT");
  } finally {
    await reader.query("ROLLBACK");
    reader.release();
    await migration;
  }
  expect((await pool.query("select user_id from envelope")).rows).toEqual([{ user_id: "owner" }]);
});
