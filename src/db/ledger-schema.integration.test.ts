import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import * as schema from "./schema";

vi.mock("server-only", () => ({}));
vi.mock("../server/database", () => ({ getDatabase: () => database }));
import { appendChange, writeLedger } from "../server/ledger-write";

const pool = new Pool({ connectionString: localTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
const database = drizzle(pool, { schema });

async function clear() {
  await pool.query('TRUNCATE "user", "folder", "card" CASCADE');
}
beforeEach(async () => {
  await clear();
  await pool.query(`insert into "user" (id, name, email) values
    ('a', 'Example A', 'a@example.invalid'), ('b', 'Example B', 'b@example.invalid')`);
});
afterAll(async () => {
  await clear();
  await pool.end();
});

it("requires an existing owner and permits shared names across users", async () => {
  for (const table of ["budget_account", "tag"]) {
    const insert = (id: string, owner: string | null, name: string) => pool.query(
      table === "budget_account"
        ? "insert into budget_account (id, user_id, name, kind) values ($1, $2, $3, 'checking')"
        : "insert into tag (id, user_id, name) values ($1, $2, $3)",
      [id, owner, name],
    );
    await expect(insert("none", null, "None")).rejects.toMatchObject({ code: "23502" });
    await expect(insert("unknown", "missing", "Unknown")).rejects.toMatchObject({ code: "23503" });
    await insert("a", "a", "Shared");
    await insert("b", "b", "shared");
    await expect(insert("duplicate", "a", "SHARED")).rejects.toMatchObject({ code: "23505" });
  }
  await expect(pool.query("delete from \"user\" where id = 'a'")).rejects.toMatchObject({ code: "23503" });
  await expect(pool.query("insert into import_batch (id, user_id) values ('batch', 'unknown')")).rejects.toMatchObject({ code: "23503" });
});

it("enforces transfer references and nonempty source identity", async () => {
  await pool.query("insert into budget_account (id, user_id, name, kind) values ('a', 'a', 'Cash', 'cash'), ('b', 'a', 'Bank', 'checking')");
  const insert = (id: string, sourceId: string | null, accountId = "a") => database.insert(schema.ledgerTransaction).values({
    id, sourceId, accountId, userId: "a", kind: "income", date: "2026-12-21",
    payee: "Example shop", amountCents: 100, source: "example",
  });
  await insert("one", "source");
  await expect(insert("duplicate", "source")).rejects.toMatchObject({ cause: { code: "23505" } });
  await insert("other", "source", "b");
  await insert("none1", null);
  await insert("none2", null);
  await insert("empty1", "");
  await insert("empty2", "");
  await expect(pool.query("update ledger_transaction set kind = 'transfer' where id = 'one'")).rejects.toMatchObject({ code: "23514" });
  await pool.query("update ledger_transaction set kind = 'transfer', other_account_id = 'b' where id = 'one'");
  await expect(pool.query("delete from budget_account where id = 'b'")).rejects.toMatchObject({ code: "23503" });
});

it("writes audit records atomically and refuses modification of the append-only log", async () => {
  const account = { id: "account", userId: "a", name: "Example", kind: "cash" as const };
  const actor = { kind: "user" as const, id: "a" };
  await expect(writeLedger(async (tx) => {
    await tx.insert(schema.budgetAccount).values(account);
    await appendChange(tx, "missing", actor, {
      entity: "account", entityId: account.id, before: null, after: account,
    });
  })).rejects.toMatchObject({ cause: { code: "23503" } });
  expect(await database.select().from(schema.budgetAccount)).toEqual([]);
  expect(await database.select().from(schema.changeLog)).toEqual([]);
  await writeLedger(async (tx) => {
    await tx.insert(schema.budgetAccount).values(account);
    await appendChange(tx, "a", actor, {
      entity: "account", entityId: account.id, before: null, after: account,
    });
  });
  const logs = await database.select().from(schema.changeLog);
  expect(logs).toMatchObject([{ userId: "a", actorKind: "user", actorId: "a", before: null, after: account, batchId: null }]);
  expect(logs[0].at).toBeInstanceOf(Date);
  await expect(pool.query("delete from change_log")).rejects.toThrow("append-only");
  await expect(pool.query("update change_log set actor_id = 'b'")).rejects.toThrow("append-only");
  expect(await database.select().from(schema.changeLog)).toEqual(logs);
});

it("accepts prior deployment card and category insert/delete shapes", async () => {
  await pool.query("insert into card (id, name, format, user_id) values ('card', 'Example', 'amex', 'a')");
  await pool.query("insert into envelope (id, name, user_id) values ('category', 'Example', 'a')");
  expect((await pool.query("select default_account_id, default_tag_id from card")).rows).toEqual([{ default_account_id: null, default_tag_id: null }]);
  await pool.query("delete from card where id = 'card'; delete from envelope where id = 'category'");
});

it("requires a known owner for transactions, batches and audit records", async () => {
  await pool.query("insert into budget_account (id, user_id, name, kind) values ('account', 'a', 'Cash', 'cash')");
  const inserts = [
    "insert into import_batch(id, user_id) values ('batch', $1)",
    `insert into ledger_transaction(id, user_id, account_id, kind, date, payee, amount_cents, source)
      values ('transaction', $1, 'account', 'income', '2026-12-21', 'Example', 100, 'manual')`,
    `insert into change_log(id, user_id, actor_kind, actor_id, entity, entity_id)
      values ('log', $1, 'user', 'a', 'account', 'account')`,
  ];
  for (const insert of inserts) {
    await expect(pool.query(insert, [null])).rejects.toMatchObject({ code: "23502" });
    await expect(pool.query(insert, ["unknown"])).rejects.toMatchObject({ code: "23503" });
  }
});
