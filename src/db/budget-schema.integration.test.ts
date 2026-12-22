import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import { card, envelope, folder, run, runRow } from "./budget-schema";

const pool = new Pool({ connectionString: localTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
const database = drizzle(pool);
beforeEach(async () => { await pool.query('TRUNCATE "envelope", "folder", "card" CASCADE'); });
afterAll(async () => { await pool.end(); });

describe.sequential("budgeting schema on the migrated test database", () => {
  it("adds the three tables with the declared Drizzle columns", async () => {
    const result = await pool.query("select count(*) from information_schema.tables where table_schema = 'public' and table_name in ('folder', 'envelope', 'card')");
    expect(result.rows[0].count).toBe("3");
    await database.insert(folder).values({ id: "root", name: "Home" });
    await database.insert(envelope).values({ id: "category", name: "Groceries", folderId: "root" });
    await database.insert(card).values({ id: "card", name: "Example card", format: "amex" });
    expect(await database.select().from(envelope)).toEqual([{ id: "category", name: "Groceries", folderId: "root", userId: null }]);
  });

  it("allows only one run per card and stores date-only rows with unticked defaults", async () => {
    await database.insert(card).values({ id: "card", name: "Example", format: "amex" });
    const uploadedAt = new Date("2026-11-14T18:00:00Z");
    await database.insert(run).values({ id: "run", cardId: "card", uploadedAt, balanceCents: 124018 });
    await expect(pool.query(`insert into "run" (id, card_id, balance_cents) values ('second', 'card', 0)`)).rejects.toMatchObject({ code: "23505" });
    await database.insert(runRow).values({ id: "row", runId: "run", position: 1, date: "2026-11-14", description: "Example merchant", amountCents: -2545 });
    expect(await database.select().from(run)).toEqual([{ id: "run", cardId: "card", uploadedAt, balanceCents: 124018, doneAt: null }]);
    expect(await database.select().from(runRow)).toEqual([{ id: "row", runId: "run", position: 1, date: "2026-11-14", description: "Example merchant", amountCents: -2545, open: false, envelopeId: null, categorySource: null }]);
  });

  it.each([null, "parent"])("rejects case-insensitive sibling folder duplicates under %s", async (parent) => {
    await pool.query("insert into folder (id, name) values ('parent', 'Home')");
    await pool.query("insert into folder (id, name, parent_folder_id) values ('first', 'Food', $1)", [parent]);
    await expect(pool.query("insert into folder (id, name, parent_folder_id) values ('second', 'fOoD', $1)", [parent])).rejects.toMatchObject({ code: "23505" });
  });

  it.each([null, "parent"])("rejects case-insensitive category duplicates under %s", async (parent) => {
    await pool.query("insert into folder (id, name) values ('parent', 'Home')");
    await pool.query("insert into envelope (id, name, folder_id) values ('first', 'Food', $1)", [parent]);
    await expect(pool.query("insert into envelope (id, name, folder_id) values ('second', 'fOoD', $1)", [parent])).rejects.toMatchObject({ code: "23505" });
  });

  it("rejects case-insensitive card duplicates and unsupported formats", async () => {
    await pool.query("insert into card (id, name, format) values ('first', 'Example', 'amex')");
    await expect(pool.query("insert into card (id, name, format) values ('second', 'eXample', 'chase')")).rejects.toMatchObject({ code: "23505" });
    await expect(pool.query("insert into card (id, name, format) values ('other', 'Other', 'visa')")).rejects.toMatchObject({ code: "23514" });
    await pool.query("insert into card (id, name, format) values ('chase', 'Other', 'chase')");
  });

  it.each(["folder", "envelope", "card"])("enforces Unicode case equality while retaining accents for %s", async (table) => {
    const insert = (id: string, name: string) => table === "card"
      ? pool.query(`insert into card (id, name, format) values ($1, $2, 'amex')`, [id, name])
      : pool.query(`insert into "${table}" (id, name) values ($1, $2)`, [id, name]);
    await insert("first", "ΟΣ");
    await expect(insert("second", "ος")).rejects.toMatchObject({ code: "23505" });
    await insert("third", "όσ");
    await insert("plain", "x1");
    await insert("circled", "x①");
    await insert("sharp", "ß");
    await insert("letters", "ss");
  });

  it.each(["folder", "envelope", "card"])("rejects newer Unicode case pairs in every naming scope for %s", async (table) => {
    await pool.query("insert into folder (id, name) values ('parent', 'Parent')");
    const parents = table === "card" ? [null] : [null, "parent"];
    for (const [upper, lower] of [["Ꟑ", "ꟑ"], ["𐕰", "𐖗"]]) {
      for (const parent of parents) {
        const insert = (id: string, name: string) => table === "card"
          ? pool.query("insert into card (id, name, format) values ($1, $2, 'amex')", [id, name])
          : pool.query(`insert into "${table}" (id, name, "${table === "folder" ? "parent_folder_id" : "folder_id"}") values ($1, $2, $3)`, [id, name, parent]);
        const id = `${upper}-${parent ?? "root"}`;
        await insert(id, upper);
        await expect(insert(`${id}-duplicate`, lower)).rejects.toMatchObject({ code: "23505" });
      }
    }
  });

  it.each(["folder", "envelope"])("refuses deletion of a folder referenced by a %s", async (kind) => {
    await pool.query("insert into folder (id, name) values ('parent', 'Home')");
    if (kind === "folder") await pool.query("insert into folder (id, name, parent_folder_id) values ('child', 'Food', 'parent')");
    else await pool.query("insert into envelope (id, name, folder_id) values ('child', 'Food', 'parent')");
    await expect(pool.query("delete from folder where id = 'parent'")).rejects.toMatchObject({ code: "23503" });
    expect((await pool.query("select count(*) from folder where id = 'parent'")).rows[0].count).toBe("1");
  });

  it.each([null, "parent"])("allows separate name sets for folders and categories under %s", async (parent) => {
    await pool.query("insert into folder (id, name) values ('parent', 'Home')");
    await pool.query("insert into folder (id, name, parent_folder_id) values ('first', 'Food', $1)", [parent]);
    await pool.query("insert into envelope (id, name, folder_id) values ('second', 'FOOD', $1)", [parent]);
    expect((await pool.query("select count(*) from envelope")).rows[0].count).toBe("1");
  });

  it("allows names to repeat in different folders", async () => {
    await pool.query("insert into folder (id, name) values ('a', 'Home'), ('b', 'Business')");
    await pool.query("insert into folder (id, name, parent_folder_id) values ('c', 'Food', 'a'), ('d', 'food', 'b')");
    await pool.query("insert into envelope (id, name, folder_id) values ('e', 'Groceries', 'a'), ('f', 'groceries', 'b')");
    expect((await pool.query("select count(*) from envelope")).rows[0].count).toBe("2");
  });
});

it.each(["folder", "envelope", "card"])("keeps owned and ownerless name uniqueness for %s", async (table) => {
  await pool.query('insert into "user" (id, name, email) values ($1, $1, $2), ($3, $3, $4) on conflict do nothing', ["name-owner-a", "name-a@example.invalid", "name-owner-b", "name-b@example.invalid"]);
  const insert = (id: string, owner: string | null, name: string) => pool.query(
    table === "card"
      ? `insert into card (id, user_id, name, format) values ($1, $2, $3, 'amex')`
      : `insert into "${table}" (id, user_id, name) values ($1, $2, $3)`,
    [id, owner, name],
  );
  await insert("a", "name-owner-a", "Shared");
  await insert("b", "name-owner-b", "shared");
  await insert("legacy", null, "shared");
  await expect(insert("duplicate-a", "name-owner-a", "SHARED")).rejects.toMatchObject({ code: "23505" });
  await expect(insert("duplicate-b", "name-owner-b", "SHARED")).rejects.toMatchObject({ code: "23505" });
  await expect(insert("duplicate-legacy", null, "SHARED")).rejects.toMatchObject({ code: "23505" });
});

it.each(["folder", "envelope"])("keeps nested name uniqueness per owner and parent for %s", async (table) => {
  await pool.query('insert into "user" (id, name, email) values ($1, $1, $2), ($3, $3, $4) on conflict do nothing', ["name-owner-a", "name-a@example.invalid", "name-owner-b", "name-b@example.invalid"]);
  await pool.query("insert into folder (id, name) values ('parent-a', 'Parent A'), ('parent-b', 'Parent B')");
  const parentColumn = table === "folder" ? "parent_folder_id" : "folder_id";
  const insert = (id: string, owner: string | null, parent: string) => pool.query(
    `insert into "${table}" (id, user_id, name, ${parentColumn}) values ($1, $2, 'Shared', $3)`,
    [id, owner, parent],
  );
  await insert("a", "name-owner-a", "parent-a");
  await insert("b", "name-owner-b", "parent-a");
  await insert("legacy", null, "parent-a");
  await insert("other-parent", "name-owner-a", "parent-b");
  await expect(insert("duplicate-a", "name-owner-a", "parent-a")).rejects.toMatchObject({ code: "23505" });
  await expect(insert("duplicate-legacy", null, "parent-a")).rejects.toMatchObject({ code: "23505" });
});
