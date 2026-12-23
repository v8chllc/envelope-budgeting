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
// Limit the migration under test to 0009 even as later migrations are added.
const migrations = readMigrationFiles(config).slice(0, 10);
const tables = ["card", "payee_mapping", "transaction_note", "folder", "envelope"];

async function resetSchema() {
  await pool.query("DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public");
}

beforeEach(async () => {
  await resetSchema();
  await new PgDialect().migrate(migrations.slice(0, 9), db._.session as unknown as Parameters<PgDialect["migrate"]>[1], config);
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

async function addBudget(suffix: string, owner: string | null) {
  await pool.query("insert into folder (id, name, user_id) values ($1, $1, $2)", ["folder-" + suffix, owner]);
  await pool.query("insert into envelope (id, name, folder_id, user_id) values ($1, $1, $2, $3)", ["category-" + suffix, "folder-" + suffix, owner]);
  await pool.query("insert into card (id, name, format, user_id) values ($1, $1, 'amex', $2)", ["card-" + suffix, owner]);
  await pool.query("insert into payee_mapping (id, text, envelope_id, user_id) values ($1, 'Shop', $2, $3)", ["mapping-" + suffix, "category-" + suffix, owner]);
  await pool.query("insert into transaction_note (id, text, envelope_id, amount_cents, date, user_id) values ($1, 'Shop', $2, 1000, '2026-12-01', $3)", ["note-" + suffix, "category-" + suffix, owner]);
}

async function snapshot() {
  const data = await Promise.all(tables.map(async (table) => (await pool.query(`select * from "${table}" order by id`)).rows));
  const columns = (await pool.query("select table_name, column_name, is_nullable from information_schema.columns where table_schema = 'public' order by table_name, column_name")).rows;
  const indexes = (await pool.query("select indexname, indexdef from pg_indexes where schemaname = 'public' order by indexname")).rows;
  const journal = (await pool.query("select * from drizzle.__drizzle_migrations order by id")).rows;
  return { data, columns, indexes, journal };
}

const migrateRequiredOwnership = () => new PgDialect().migrate(migrations, db._.session as unknown as Parameters<PgDialect["migrate"]>[1], config);

it("backfills only missing owners and refuses ownerless writes to every table", async () => {
  await addUser("owner");
  await addBudget("owned", "owner");
  await addBudget("legacy", null);
  // Identical names in distinct parent scopes remain valid.
  await pool.query("update envelope set name = 'Shared'");
  await pool.query("insert into folder (id, name, parent_folder_id, user_id) values ('child-a', 'Shared', 'folder-owned', 'owner'), ('child-b', 'shared', 'folder-legacy', null)");
  await migrateRequiredOwnership();
  for (const table of tables) {
    const rows = (await pool.query(`select user_id from "${table}"`)).rows;
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.every((row) => row.user_id === "owner")).toBe(true);
    await expect(pool.query(`update "${table}" set user_id = null`)).rejects.toMatchObject({ code: "23502" });
  }
  await expect(pool.query("insert into folder (id, name) values ('new', 'New')")).rejects.toMatchObject({ code: "23502" });
  await expect(pool.query("insert into envelope (id, name) values ('new', 'New')")).rejects.toMatchObject({ code: "23502" });
  await expect(pool.query("insert into card (id, name, format) values ('new', 'New', 'amex')")).rejects.toMatchObject({ code: "23502" });
  await expect(pool.query("insert into payee_mapping (id, text, envelope_id) values ('new', 'New', 'category-owned')")).rejects.toMatchObject({ code: "23502" });
  await expect(pool.query("insert into transaction_note (id, text, envelope_id, amount_cents, date) values ('new', 'New', 'category-owned', 1000, '2026-12-01')")).rejects.toMatchObject({ code: "23502" });
});

it.each([0, 2])("refuses ownerless rows with %s users without changing the database", async (count) => {
  for (let i = 0; i < count; i++) await addUser("owner" + i);
  await addBudget("legacy", null);
  const before = await snapshot();
  await expect(migrateRequiredOwnership()).rejects.toMatchObject({
    cause: { message: `Budget ownership backfill requires exactly one user; found ${count}` },
  });
  expect(await snapshot()).toEqual(before);
});

it.each([0, 1, 2])("migrates without ownerless rows with %s users", async (count) => {
  for (let i = 0; i < count; i++) {
    await addUser("owner" + i);
    await addBudget("owned" + i, "owner" + i);
  }
  const before = await snapshot();
  await migrateRequiredOwnership();
  const after = await snapshot();
  expect(after.data).toEqual(before.data);
  expect(after.indexes).toEqual(before.indexes);
  expect(after.journal).toHaveLength(before.journal.length + 1);
  expect(after.columns.filter((column) => tables.includes(column.table_name) && column.column_name === "user_id"))
    .toEqual(expect.arrayContaining(tables.map((table) => ({ table_name: table, column_name: "user_id", is_nullable: "NO" }))));
});

it.each([
  ["card", null],
  ["folder", null],
  ["folder", "folder-owned"],
  ["envelope", null],
  ["envelope", "folder-owned"],
])("refuses a name collision in %s under %s without changing the database", async (table, parent) => {
  await addUser("owner");
  await addBudget("owned", "owner");
  await addBudget("legacy", null);
  if (table === "card") {
    await pool.query("insert into card (id, name, format, user_id) values ('owned', 'ΟΣ', 'amex', 'owner'), ('legacy', 'ος', 'amex', null)");
  } else {
    const parentColumn = table === "folder" ? "parent_folder_id" : "folder_id";
    await pool.query(`insert into "${table}" (id, name, "${parentColumn}", user_id) values ('owned', 'ΟΣ', $1, 'owner'), ('legacy', 'ος', $1, null)`, [parent]);
  }
  const before = await snapshot();
  await expect(migrateRequiredOwnership()).rejects.toMatchObject({
    cause: { message: `Budget ownership backfill collision in ${table}: ος` },
  });
  expect(await snapshot()).toEqual(before);
});
