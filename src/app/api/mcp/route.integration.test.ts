import { randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../../../tests/support/local-test-db";
import * as schema from "@/db/schema";
import { getBudgetTree } from "@/server/budget-operations-db";
import * as ledger from "@/server/ledger-operations-db";
import { createMcpKey, getMcpKeyMetadata, replaceMcpKey } from "@/server/mcp-keys-db";
import { DELETE, GET, POST } from "./route";

const state = vi.hoisted(() => ({ allowed: new Set<string>() }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/database", () => ({ getDatabase: () => database }));
vi.mock("@/server/env", () => ({ getServerConfig: () => ({
  AUTH_EMAIL_ALLOWLIST: state.allowed, BETTER_AUTH_URL: "http://localhost:3000",
}) }));

const pool = new Pool({ connectionString: localTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
const database = drizzle(pool, { schema });
const endpoint = new URL("http://localhost:3000/api/mcp");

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
  await database.insert(schema.folder).values([
    { id: "folder-a", name: "Home", userId: "a" },
    { id: "folder-b", name: "Travel", userId: "b" },
  ]);
  await database.insert(schema.envelope).values([
    { id: "food", name: "Food", userId: "a", folderId: "folder-a" },
    { id: "utilities", name: "Utilities", userId: "a" },
    { id: "travel", name: "Travel", userId: "b", folderId: "folder-b" },
  ]);
  await database.insert(schema.tag).values([
    { id: "tag-a", name: "Example tag", userId: "a" },
    { id: "tag-b", name: "Other tag", userId: "b" },
  ]);
  await database.insert(schema.budgetAccount).values([
    { id: "bank-a", userId: "a", name: "Checking", kind: "checking", tagId: "tag-a" },
    { id: "cash-a", userId: "a", name: "Cash", kind: "cash" },
    { id: "bank-b", userId: "b", name: "Checking", kind: "checking", tagId: "tag-b" },
  ]);
  await database.insert(schema.importBatch).values([
    { id: "batch-a", userId: "a" }, { id: "batch-b", userId: "b" },
  ]);
  await database.insert(schema.ledgerTransaction).values([
    { id: "split", userId: "a", accountId: "bank-a", tagId: "tag-a", batchId: "batch-a", date: "2026-12-01", kind: "expense", amountCents: -300, payee: "Example split", source: "manual" },
    { id: "transfer", userId: "a", accountId: "cash-a", otherAccountId: "bank-a", date: "2026-12-02", kind: "transfer", amountCents: -100, payee: "Example transfer", source: "manual" },
    { id: "income", userId: "a", accountId: "cash-a", date: "2026-12-03", kind: "income", amountCents: 500, payee: "Example income", source: "manual" },
    { id: "other", userId: "b", accountId: "bank-b", tagId: "tag-b", batchId: "batch-b", date: "2026-12-01", kind: "expense", amountCents: -900, payee: "Other owner", source: "manual" },
  ]);
  await database.insert(schema.transactionLine).values([
    { transactionId: "split", position: 0, envelopeId: "food", amountCents: -100 },
    { transactionId: "split", position: 1, envelopeId: "utilities", amountCents: -200 },
    { transactionId: "income", position: 0, envelopeId: null, amountCents: 500 },
    { transactionId: "other", position: 0, envelopeId: "travel", amountCents: -900 },
  ]);
});
afterAll(async () => {
  await clear();
  await pool.end();
});

async function requiredKey(owner: string) {
  const result = await createMcpKey(owner);
  if (!result) throw new Error("Expected credential creation");
  return result.key;
}

async function snapshot(includeKeys = true) {
  const tables = ["user", "folder", "envelope", "tag", "budget_account", "category_tag", "import_batch", "ledger_transaction", "transaction_line", "change_log", "session", "verification", "rate_limit", "account"];
  if (includeKeys) tables.push("mcp_key");
  return JSON.stringify(await Promise.all(tables.map(async table => (await pool.query(`SELECT * FROM "${table}" ORDER BY 1, 2`)).rows)));
}

const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_transactions", arguments: {} } };
function request(key: string | null, method = "POST", origin?: string) {
  const headers = new Headers({ Accept: "application/json, text/event-stream", "Content-Type": "application/json" });
  if (key !== null) headers.set("Authorization", `Bearer ${key}`);
  if (origin !== undefined) headers.set("Origin", origin);
  return new Request(endpoint, { method, headers, body: method === "POST" ? JSON.stringify(call) : undefined });
}

it("refuses missing, wrong, revoked and no-longer-allowed owner keys uniformly before dispatch", async () => {
  const revoked = await requiredKey("a");
  const other = await requiredKey("b");
  const replacement = await replaceMcpKey("a");
  if (!replacement) throw new Error("Expected replacement");
  state.allowed.delete("b@example.invalid");
  const before = await snapshot();
  for (const key of [null, randomBytes(32).toString("hex"), revoked, other]) {
    for (const [handler, method] of [[POST, "POST"], [GET, "GET"], [DELETE, "DELETE"]] as const) {
      const response = await handler(request(key, method));
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      expect(await response.json()).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Authentication required." } });
    }
  }
  expect(await snapshot() === before).toBe(true);
  const rejectedOrigin = await POST(request(replacement.key, "POST", "https://untrusted.example.invalid"));
  expect(rejectedOrigin.status).toBe(403);
  expect(await snapshot() === before).toBe(true);
});

async function connect(key: string) {
  const client = new Client({ name: "test-client", version: "1" });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
    fetch: async (input, init) => {
      const req = new Request(input, init);
      const handler = req.method === "POST" ? POST : req.method === "GET" ? GET : DELETE;
      const response = await handler(req);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.has("mcp-session-id")).toBe(false);
      return response;
    },
  });
  await client.connect(transport);
  return client;
}

async function data(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError || !Array.isArray(result.content) || result.content[0]?.type !== "text") {
    throw new Error("Expected successful tool data");
  }
  return JSON.parse(result.content[0].text);
}

function json(value: unknown) {
  return JSON.parse(JSON.stringify(value));
}

it("serves six read-only tools through an SDK client, matching existing operations and the key owner", async () => {
  const a = await requiredKey("a");
  const b = await requiredKey("b");
  const before = await snapshot(false);
  const clientA = await connect(a);
  const clientB = await connect(b);
  try {
    const tools = (await clientA.listTools()).tools;
    expect(tools.map(tool => tool.name).sort()).toEqual([
      "get_accounts", "get_balances", "get_batches", "get_categories", "get_tags", "get_transactions",
    ]);
    expect(tools.every(tool => tool.annotations?.readOnlyHint && !tool.annotations.destructiveHint)).toBe(true);
    for (const [owner, client] of [["a", clientA], ["b", clientB]] as const) {
      expect(await data(client, "get_accounts")).toEqual(json(await ledger.getAccounts(owner)));
      expect(await data(client, "get_tags")).toEqual(json(await ledger.getTags(owner)));
      expect(await data(client, "get_batches")).toEqual(json(await ledger.getBatches(owner)));
      expect(await data(client, "get_transactions")).toEqual(json(await ledger.getTransactions(owner)));
      // D-1: these operations retain the application's current category semantics.
      expect(await data(client, "get_categories")).toEqual(json(await getBudgetTree()));
      expect(await data(client, "get_balances")).toEqual(json(await ledger.getBalances(owner)));
    }
    const forbiddenOwner = await clientA.callTool({ name: "get_accounts", arguments: { userId: "b" } });
    expect(forbiddenOwner.isError).toBe(true);
    const unknownTool = await clientA.callTool({ name: "delete_transaction", arguments: { id: "split" } });
    expect(unknownTool.isError).toBe(true);
    expect(await snapshot(false) === before).toBe(true);

    // Each authenticated request must write the owner's last-used time.
    await pool.query("UPDATE mcp_key SET last_used_at = '2000-01-01T00:00:00Z'");
    await clientA.listTools();
    expect((await getMcpKeyMetadata("a"))?.lastUsedAt?.getTime()).toBeGreaterThan(Date.parse("2000-01-01"));
    expect((await getMcpKeyMetadata("b"))?.lastUsedAt?.getTime()).toBe(Date.parse("2000-01-01"));
    expect((await GET(request(a, "GET"))).status).toBe(405);
    expect((await DELETE(request(a, "DELETE"))).status).toBe(405);
  } finally {
    await clientA.close();
    await clientB.close();
  }
});

it("applies each transaction filter conjunctively, retaining full matching transactions", async () => {
  const client = await connect(await requiredKey("a"));
  try {
    const entries = await ledger.getTransactions("a");
    const cases: [Record<string, unknown>, string[]][] = [
      [{ accountId: "bank-a" }, ["split", "transfer"]],
      [{ accountId: "cash-a" }, ["transfer", "income"]],
      [{ from: "2026-12-01", to: "2026-12-02" }, ["split", "transfer"]],
      [{ from: "2026-12-02" }, ["transfer", "income"]],
      [{ to: "2026-12-01" }, ["split"]],
      [{ categoryId: "utilities" }, ["split"]],
      [{ tagId: "tag-a" }, ["split"]],
      [{ accountId: "bank-a", from: "2026-12-01", to: "2026-12-01", categoryId: "utilities", tagId: "tag-a" }, ["split"]],
      [{ accountId: "bank-b" }, []],
      [{ tagId: "tag-b" }, []],
      [{ categoryId: "travel" }, []],
      [{ categoryId: "utilities", from: "2026-12-02" }, []],
    ];
    for (const [filters, ids] of cases) {
      expect(await data(client, "get_transactions", filters)).toEqual(json(entries.filter(row => ids.includes(row.id))));
    }
    const invalidDate = await client.callTool({ name: "get_transactions", arguments: { from: "2026-02-30" } });
    expect(invalidDate.isError).toBe(true);
  } finally {
    await client.close();
  }
});
