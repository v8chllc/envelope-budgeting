import { createHash, randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import * as schema from "../db/schema";
import { authenticateMcpKey, createMcpKey, getMcpKeyMetadata, replaceMcpKey } from "./mcp-keys-db";

const state = vi.hoisted(() => ({ allowed: new Set<string>() }));
vi.mock("server-only", () => ({}));
vi.mock("./database", () => ({ getDatabase: () => database }));
vi.mock("./env", () => ({ getServerConfig: () => ({ AUTH_EMAIL_ALLOWLIST: state.allowed }) }));

const pool = new Pool({ connectionString: localTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
const database = drizzle(pool, { schema });

async function clear() {
  await pool.query('TRUNCATE "user", "folder", "card" CASCADE');
}

beforeEach(async () => {
  await clear();
  state.allowed = new Set(["a@example.invalid", "b@example.invalid"]);
  await database.insert(schema.user).values([
    { id: "a", name: "Example A", email: "a@example.invalid" },
    { id: "b", name: "Example B", email: "b@example.invalid" },
  ]);
});
afterAll(async () => {
  await clear();
  await pool.end();
});

const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

async function requiredKey(owner: string) {
  const created = await createMcpKey(owner);
  if (!created) throw new Error("Expected credential creation");
  return created;
}

it("stores only the hash with the owner and creates only one current key", async () => {
  expect(await getMcpKeyMetadata("a")).toBeNull();
  const created = await requiredKey("a");
  const [stored] = await database.select().from(schema.mcpKey);
  expect(/^[0-9a-f]{64}$/.test(created.key)).toBe(true);
  expect(stored.keyHash === hashKey(created.key)).toBe(true);
  expect(stored.userId).toBe("a");
  expect(await getMcpKeyMetadata("a")).toEqual({ createdAt: stored.createdAt, lastUsedAt: null });
  expect(await getMcpKeyMetadata("b")).toBeNull();
  expect((await createMcpKey("a")) === null).toBe(true);
  expect((await database.select().from(schema.mcpKey)).length).toBe(1);
});

it("atomically admits only one concurrent creation", async () => {
  const results = await Promise.all([createMcpKey("a"), createMcpKey("a")]);
  expect(results.filter(Boolean).length).toBe(1);
  expect((await database.select().from(schema.mcpKey)).length).toBe(1);
});

it("refuses absent, wrong, revoked and disallowed keys without changing storage", async () => {
  const first = await requiredKey("a");
  const other = await requiredKey("b");
  state.allowed.delete("b@example.invalid");
  const before = await database.select().from(schema.mcpKey).orderBy(schema.mcpKey.userId);
  for (const key of [null, randomBytes(32).toString("hex"), other.key]) {
    expect(await authenticateMcpKey(key)).toBeNull();
  }
  const after = await database.select().from(schema.mcpKey).orderBy(schema.mcpKey.userId);
  expect(JSON.stringify(after) === JSON.stringify(before)).toBe(true);

  const identity = await authenticateMcpKey(first.key);
  expect(identity).toEqual({ userId: "a", keyId: before[0].id });
  expect((await getMcpKeyMetadata("a"))?.lastUsedAt).toBeInstanceOf(Date);
  expect((await getMcpKeyMetadata("b"))?.lastUsedAt).toBeNull();

  const replacement = await replaceMcpKey("a");
  if (!replacement) throw new Error("Expected credential replacement");
  expect(replacement.key !== first.key).toBe(true);
  const [stored] = await database.select().from(schema.mcpKey).orderBy(schema.mcpKey.userId);
  expect(stored.keyHash === hashKey(replacement.key)).toBe(true);
  expect(stored.lastUsedAt).toBeNull();
  expect(stored.createdAt.getTime()).toBeGreaterThanOrEqual(first.createdAt.getTime());
  expect(await authenticateMcpKey(first.key)).toBeNull();
  expect((await getMcpKeyMetadata("a"))?.lastUsedAt).toBeNull();
  expect(await authenticateMcpKey(replacement.key)).toEqual(identity);
});

it("rejects a credential when replacement commits before the authentication lock", async () => {
  const first = await requiredKey("a");
  const writer = await pool.connect();
  let authentication: ReturnType<typeof authenticateMcpKey> | undefined;
  try {
    await writer.query("BEGIN");
    await writer.query("UPDATE mcp_key SET key_hash = $1 WHERE user_id = 'a'", [
      hashKey(randomBytes(32).toString("hex")),
    ]);
    authentication = authenticateMcpKey(first.key);
    await expect.poll(async () => {
      const result = await pool.query("SELECT count(*)::int AS waiting FROM pg_locks WHERE NOT granted AND locktype = 'transactionid'");
      return result.rows[0].waiting > 0;
    }).toBe(true);
    await writer.query("COMMIT");
  } finally {
    await writer.query("ROLLBACK");
    writer.release();
  }
  expect(await authentication).toBeNull();
  expect((await getMcpKeyMetadata("a"))?.lastUsedAt).toBeNull();
});
