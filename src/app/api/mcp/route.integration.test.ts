import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../../../tests/support/local-test-db";
import * as schema from "@/db/schema";
import { addCard, getBudgetTree, getCards } from "@/server/budget-operations-db";
import { addNote, getMappings, getNotes } from "@/server/category-rules-db";
import * as runs from "@/server/run-operations-db";
import { MAX_EXPORT_BYTES } from "@/lib/upload-limit";
import { saveFill } from "@/server/fill-operations-db";
import * as ledger from "@/server/ledger-operations-db";
import { createMcpKey, getMcpKeyMetadata, replaceMcpKey } from "@/server/mcp-keys-db";
import { DELETE, GET, POST } from "./route";

const state = vi.hoisted(() => ({ allowed: new Set<string>() }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/database", () => ({ getDatabase: () => database }));
vi.mock("@/server/env", () => ({ getServerConfig: () => ({
  OWNER_EMAILS: state.allowed, BETTER_AUTH_URL: "http://localhost:3000",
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
  const tables = ["user", "folder", "envelope", "envelope_target", "tag", "budget_account", "category_tag", "card", "run", "run_row", "payee_mapping", "transaction_note", "import_preview", "import_batch", "ledger_transaction", "transaction_line", "fill_line", "fill", "budget_setting", "change_log", "session", "verification", "rate_limit", "account"];
  if (includeKeys) tables.push("mcp_key");
  return JSON.stringify(await Promise.all(tables.map(async table => (await pool.query(`SELECT * FROM "${table}" ORDER BY 1, 2`)).rows)));
}

const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_transactions", arguments: {} } };
function request(key: string | null, method = "POST", origin?: string, body: unknown = call) {
  const headers = new Headers({ Accept: "application/json, text/event-stream", "Content-Type": "application/json" });
  if (key !== null) headers.set("Authorization", `Bearer ${key}`);
  if (origin !== undefined) headers.set("Origin", origin);
  return new Request(endpoint, { method, headers, body: method === "POST" ? JSON.stringify(body) : undefined });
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

it("preserves the six original read tools through the SDK client, matching existing operations and the key owner", async () => {
  const a = await requiredKey("a");
  const b = await requiredKey("b");
  const before = await snapshot(false);
  const clientA = await connect(a);
  const clientB = await connect(b);
  try {
    const tools = (await clientA.listTools()).tools;
    const readTools = tools.filter(tool => tool.name.startsWith("get_"));
    expect(readTools.map(tool => tool.name).sort()).toEqual([
      "get_accounts", "get_balances", "get_batches", "get_card_upload", "get_cards", "get_categories", "get_category_targets", "get_fills", "get_fills_per_month", "get_tags", "get_transactions",
    ]);
    expect(readTools.every(tool => tool.annotations?.readOnlyHint && !tool.annotations.destructiveHint)).toBe(true);
    expect(tools.filter(tool => /card|upload|payment|split/.test(tool.name)).map(tool => tool.name).sort()).toEqual([
      "get_card_upload", "get_cards", "set_card_defaults", "set_card_rows_category", "set_card_rows_open", "upload_card_export",
    ]);

    for (const [owner, client] of [["a", clientA], ["b", clientB]] as const) {
      expect(await data(client, "get_accounts")).toEqual(json(await ledger.getAccounts(owner)));
      expect(await data(client, "get_tags")).toEqual(json(await ledger.getTags(owner)));
      expect(await data(client, "get_batches")).toEqual(json(await ledger.getBatches(owner)));
      expect(await data(client, "get_transactions")).toEqual(json(await ledger.getTransactions(owner)));
      // D-1: these operations retain the authenticated owner's category semantics.
      expect(await data(client, "get_categories")).toEqual(json(await getBudgetTree(owner)));
      expect(await data(client, "get_balances")).toEqual(json(await ledger.getBalances(owner)));
    }
    const forbiddenOwner = await clientA.callTool({ name: "get_accounts", arguments: { userId: "b" } });
    expect(forbiddenOwner.isError).toBe(true);
    const unknownTool = await clientA.callTool({ name: "unknown_transaction_tool", arguments: { id: "split" } });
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

it("reads only owned cards and matches Cards, Reconcile and Split through upload states", async () => {
  await database.insert(schema.card).values([
    { id: "card-a", userId: "a", name: "Example Amex", format: "amex", defaultAccountId: "bank-a", defaultTagId: "tag-a" },
    { id: "empty-a", userId: "a", name: "Example Chase", format: "chase" },
    { id: "card-b", userId: "b", name: "Other card", format: "amex" },
  ]);
  const clientA = await connect(await requiredKey("a"));
  const clientB = await connect(await requiredKey("b"));
  const metadata = { id: "card-a", name: "Example Amex", format: "amex", defaultAccountId: "bank-a", defaultTagId: "tag-a" };
  const empty = { id: "empty-a", name: "Example Chase", format: "chase", defaultAccountId: null, defaultTagId: null, upload: null };
  try {
    expect(await data(clientA, "get_cards")).toEqual([{ ...metadata, upload: null }, empty]);
    expect(await data(clientB, "get_cards")).toEqual([{ id: "card-b", name: "Other card", format: "amex", defaultAccountId: null, defaultTagId: null, upload: null }]);
    expect(await data(clientA, "get_card_upload", { cardId: "empty-a" })).toEqual({ ...empty, rows: [], categoryTotals: [] });
    for (const cardId of ["card-b", "missing"]) await refused(clientA, "get_card_upload", { cardId }, "Record not found.");

    await database.insert(schema.payeeMapping).values({ id: "mapping-a", userId: "a", text: "Example food", envelopeId: "food" });
    await runs.loadRun("a", "card-a", "Date,Description,Amount\n12/01/2026,Example food,10.00\n12/02/2026,Example utility,2.00\n12/02/2026,Example refund,-2.00", 1000);
    const initial = await runs.getReconcile("a", "card-a");
    if (initial.kind !== "run") throw new Error("Expected upload");
    const [utility, refund, food] = initial.rows;
    expect(food.categorySource).toBe("mapping");
    const check = async (step: string, paymentRecorded = false) => {
      const home = (await runs.getCardsHome("a")).find(card => card.id === "card-a")!;
      const latest = home.run!;
      expect(latest.step).toBe(step);
      const upload = { id: latest.id, uploadedAt: latest.uploadedAt, balanceCents: latest.balanceCents,
        openTotalCents: latest.openTotalCents, differenceCents: latest.differenceCents, step, paymentRecorded };
      const reconcile = await runs.getReconcile("a", "card-a");
      const split = await runs.getSplit("a", "card-a");
      if (reconcile.kind !== "run" || split.kind !== "run") throw new Error("Expected upload");
      const rows = reconcile.rows.map(({ id, date, description, amountCents, open, envelopeId, categorySource }) =>
        ({ id, date, description, amountCents, open, envelopeId, categorySource }));
      const categoryTotals = split.categories.map(({ id, amountCents }) => ({ envelopeId: id, amountCents }));
      expect(await data(clientA, "get_cards")).toEqual(json([{ ...metadata, upload }, empty]));
      expect(await data(clientA, "get_card_upload", { cardId: "card-a" })).toEqual(json({ ...metadata, upload, rows, categoryTotals }));
    };
    await check("Reconcile");
    for (const row of initial.rows) await runs.setRowOpen("a", "card-a", row.id, true);
    await check("Categorize");
    await runs.setRowEnvelope("a", "card-a", food.id, "food");
    await runs.setRowsEnvelope("a", "card-a", [utility.id, refund.id], "utilities");
    await check("Split ready");
    await runs.markRunDone("a", "card-a", initial.run.id);
    await check("Done");
    expect(await runs.recordPayment("a", "card-a", initial.run.id, { accountId: "bank-a", tagId: "tag-a", date: "2026-12-03" })).toMatchObject({ ok: true });
    await check("Done", true);
  } finally {
    await clientA.close();
    await clientB.close();
  }
});

it("projects only accessible card default references in both read tools", async () => {
  await database.insert(schema.card).values([
    { id: "foreign-account", userId: "a", name: "A card", format: "amex", defaultAccountId: "bank-b", defaultTagId: "tag-a" },
    { id: "foreign-tag", userId: "a", name: "B card", format: "chase", defaultAccountId: "bank-a", defaultTagId: "tag-b" },
    { id: "own-defaults", userId: "a", name: "C card", format: "amex", defaultAccountId: "bank-a", defaultTagId: "tag-a" },
    { id: "no-defaults", userId: "a", name: "D card", format: "amex" },
  ]);
  const client = await connect(await requiredKey("a"));
  try {
    const expected = [
      { id: "foreign-account", name: "A card", format: "amex", defaultAccountId: null, defaultTagId: "tag-a", upload: null },
      { id: "foreign-tag", name: "B card", format: "chase", defaultAccountId: "bank-a", defaultTagId: null, upload: null },
      { id: "own-defaults", name: "C card", format: "amex", defaultAccountId: "bank-a", defaultTagId: "tag-a", upload: null },
      { id: "no-defaults", name: "D card", format: "amex", defaultAccountId: null, defaultTagId: null, upload: null },
    ];
    const before = await snapshot(false);
    expect(await data(client, "get_cards")).toEqual(expected);
    for (const card of expected) {
      expect(await data(client, "get_card_upload", { cardId: card.id })).toEqual({ ...card, rows: [], categoryTotals: [] });
    }
    expect(await snapshot(false)).toBe(before);
  } finally {
    await client.close();
  }
});

it("uploads both issuer formats through MCP using the app conversion and automatic categories", async () => {
  await database.insert(schema.card).values([
    { id: "mcp-amex", userId: "a", name: "MCP Amex", format: "amex" },
    { id: "app-amex", userId: "a", name: "App Amex", format: "amex" },
    { id: "mcp-chase", userId: "a", name: "MCP Chase", format: "chase" },
    { id: "app-chase", userId: "a", name: "App Chase", format: "chase" },
  ]);
  await database.insert(schema.payeeMapping).values({ id: "mapping", userId: "a", text: "Example shop", envelopeId: "food" });
  expect(await addNote("a", { text: "Example refund", envelopeId: "utilities", amount: "-2", date: "2026-12-02" })).toEqual({ ok: true });
  const client = await connect(await requiredKey("a"));
  try {
    const tool = (await client.listTools()).tools.find(tool => tool.name === "upload_card_export");
    expect(tool?.annotations?.readOnlyHint).toBe(false);
    for (const [format, csv] of [
      ["amex", "Date,Description,Amount,Extra\n12/01/2026,Example shop,10.00,Ignored marker\n12/02/2026,Example refund,-2.00,Ignored marker"],
      ["chase", "Transaction Date,Description,Amount,Extra\n12/01/2026,Example shop,-10.00,Ignored marker\n12/02/2026,Example refund,2.00,Ignored marker"],
    ]) {
      const before = await runs.loadRun("a", `app-${format}`, csv, 800);
      expect(before).toEqual({ ok: true });
      const result = await data(client, "upload_card_export", { cardId: `mcp-${format}`, csv, balanceCents: 800,
        expectedRowCount: 2, expectedChargesCents: 1000, expectedCreditsCents: -200, replacesUploadId: null });
      const fromApp = await runs.getReconcile("a", `app-${format}`);
      const fromMcp = await runs.getReconcile("a", `mcp-${format}`);
      if (fromApp.kind !== "run" || fromMcp.kind !== "run") throw new Error("Expected both uploads");
      expect(result).toEqual({ uploadId: fromMcp.run.id, rowCount: 2 });
      expect(fromMcp.run.balanceCents).toBe(fromApp.run.balanceCents);
      const project = (rows: typeof fromApp.rows) => rows.map(({ position, date, description, amountCents, open, envelopeId, categorySource }) =>
        ({ position, date, description, amountCents, open, envelopeId, categorySource }));
      expect(project(fromMcp.rows)).toEqual(project(fromApp.rows));
      expect(fromMcp.rows.map(row => [row.amountCents, row.open, row.envelopeId, row.categorySource])).toEqual([
        [-200, false, "utilities", "note"], [1000, false, "food", "mapping"],
      ]);
    }
    expect(await snapshot(false)).not.toContain("Ignored marker");
  } finally {
    await client.close();
  }
});

it("refuses mismatched totals, replacement IDs, invalid exports and foreign cards without changing saved state", async () => {
  await database.insert(schema.card).values([
    { id: "card-a", userId: "a", name: "Example Amex", format: "amex" },
    { id: "empty-a", userId: "a", name: "Empty Amex", format: "amex" },
    { id: "card-b", userId: "b", name: "Other card", format: "amex" },
  ]);
  const client = await connect(await requiredKey("a"));
  const csv = "Date,Description,Amount\n12/01/2026,Example shop,10.00\n12/02/2026,Example credit,-2.00";
  const input = { cardId: "card-a", csv, balanceCents: 800, expectedRowCount: 2,
    expectedChargesCents: 1000, expectedCreditsCents: -200, replacesUploadId: null as string | null };
  const conflict = "Current upload does not match replacesUploadId.";
  try {
    await refused(client, "upload_card_export", { ...input, cardId: "card-b" }, "Record not found.");
    await refused(client, "upload_card_export", { ...input, cardId: "missing" }, "Record not found.");
    await refused(client, "upload_card_export", { ...input, cardId: "empty-a", replacesUploadId: "missing" }, conflict);
    const first = await data(client, "upload_card_export", input);
    const initial = await runs.getReconcile("a", "card-a");
    if (initial.kind !== "run") throw new Error("Expected upload");
    await runs.setRowOpen("a", "card-a", initial.rows[0].id, true);
    await runs.setRowEnvelope("a", "card-a", initial.rows[0].id, "food");
    await refused(client, "upload_card_export", input, conflict);
    await refused(client, "upload_card_export", { ...input, replacesUploadId: "missing" }, conflict);
    const replacing = { ...input, replacesUploadId: first.uploadId };
    for (const expected of [
      { expectedRowCount: 3, expectedChargesCents: 1000, expectedCreditsCents: -200 },
      { expectedRowCount: 2, expectedChargesCents: 1001, expectedCreditsCents: -200 },
      { expectedRowCount: 2, expectedChargesCents: 1000, expectedCreditsCents: -201 },
    ]) {
      await refused(client, "upload_card_export", { ...replacing, ...expected },
        `Export totals do not match. Expected row count: ${expected.expectedRowCount}, charges cents: ${expected.expectedChargesCents}, credits cents: ${expected.expectedCreditsCents}. Actual row count: 2, charges cents: 1000, credits cents: -200.`);
    }
    await refused(client, "upload_card_export", { ...replacing, csv: "Date,Description" }, "Export columns do not match the card format.");
    await refused(client, "upload_card_export", { ...replacing, csv: "Date,Description,Amount" }, "Export contains no rows.");
    await refused(client, "upload_card_export", { ...replacing, csv: csv + "\n02/30/2026,Example invalid,1.00" }, "Export row 3 cannot be read.");
    await refused(client, "upload_card_export", { ...replacing, csv: csv + "\n12/03/2026,bad\0description,1.00" }, "Export row 3 cannot be read.");
    for (const balanceCents of [1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await refused(client, "upload_card_export", { ...replacing, balanceCents }, "Balance must be a safe whole number of cents.");
    }
    const oversized = "Date,Description,Amount,Extra\n12/01/2026,Example,1," + "é".repeat(MAX_EXPORT_BYTES / 2);
    expect(oversized.length).toBeLessThan(MAX_EXPORT_BYTES);
    await refused(client, "upload_card_export", { ...replacing, csv: oversized }, `Export exceeds ${MAX_EXPORT_BYTES} UTF-8 bytes.`);
    const boundary = "Date,Description,Amount,Extra\n12/01/2026,Example,1,".padEnd(MAX_EXPORT_BYTES, "x");
    expect(await data(client, "upload_card_export", { ...input, cardId: "empty-a", csv: boundary,
      balanceCents: 100, expectedRowCount: 1, expectedChargesCents: 100, expectedCreditsCents: 0 })).toEqual({
      uploadId: expect.any(String), rowCount: 1,
    });
    await refused(client, "upload_card_export", { ...replacing,
      csv: "Date,Description,Amount\n12/01/2026,Example,90071992547409.91\n12/02/2026,Example,0.02",
      expectedChargesCents: Number.MAX_SAFE_INTEGER, expectedCreditsCents: 0 },
      "Export totals do not match. Expected row count: 2, charges cents: 9007199254740991, credits cents: 0. Actual row count: 2, charges cents: 9007199254740993, credits cents: 0.");
    const second = await data(client, "upload_card_export", replacing);
    expect(second).toEqual({ uploadId: expect.any(String), rowCount: 2 });
    expect(second.uploadId).not.toBe(first.uploadId);
    const latest = await runs.getReconcile("a", "card-a");
    if (latest.kind !== "run") throw new Error("Expected upload");
    expect(latest.run.id).toBe(second.uploadId);
    expect(latest.rows.every(row => !row.open && row.envelopeId === null)).toBe(true);
    const concurrent = await Promise.all([1, 2].map(() => client.callTool({
      name: "upload_card_export", arguments: { ...input, replacesUploadId: second.uploadId },
    })));
    expect(concurrent.filter(result => !result.isError)).toHaveLength(1);
    expect(concurrent.filter(result => result.isError).map(result => result.content)).toEqual([[{ type: "text", text: conflict }]]);
  } finally {
    await client.close();
  }
});

it("saves bulk row ticks and categories with app state, Remember behavior and recorded payment preserved", async () => {
  await database.insert(schema.card).values({ id: "card-a", userId: "a", name: "Example Amex", format: "amex" });
  await database.insert(schema.payeeMapping).values({ id: "mapping", userId: "a", text: "Example shop", envelopeId: "food" });
  await runs.loadRun("a", "card-a", "Date,Description,Amount\n12/01/2026,Example shop,10.00\n12/02/2026,Example utility,2.00\n12/03/2026,Example refund,-2.00", 1000);
  const loaded = await runs.getReconcile("a", "card-a");
  if (loaded.kind !== "run") throw new Error("Expected upload");
  const [refund, utility, shop] = loaded.rows;
  const client = await connect(await requiredKey("a"));
  const ids = loaded.rows.map(row => row.id);
  const open = (rowIds: string[], open: boolean) => data(client, "set_card_rows_open", { cardId: "card-a", rowIds, open });
  const category = (rowIds: string[], envelopeId: string, remember?: boolean) =>
    data(client, "set_card_rows_category", { cardId: "card-a", rowIds, envelopeId, ...(remember === undefined ? {} : { remember }) });
  const check = async (step: string, total: number, difference: number) => {
    const [home] = await runs.getCardsHome("a");
    expect(home.run).toMatchObject({ step, openTotalCents: total, differenceCents: difference });
    expect((await data(client, "get_card_upload", { cardId: "card-a" })).upload).toMatchObject({
      step, openTotalCents: total, differenceCents: difference,
    });
  };
  try {
    const tools = (await client.listTools()).tools;
    for (const name of ["set_card_rows_open", "set_card_rows_category"]) {
      expect(tools.find(tool => tool.name === name)?.annotations?.readOnlyHint).toBe(false);
    }
    const mappings = await getMappings("a");
    expect(await open(ids, true)).toEqual({ ok: true });
    await check("Categorize", 1000, 0);
    expect(await open([utility.id, shop.id], false)).toEqual({ ok: true });
    await check("Reconcile", -200, 1200);
    expect(await open([utility.id, shop.id], true)).toEqual({ ok: true });
    await check("Categorize", 1000, 0);
    expect(await category([shop.id, utility.id], "utilities")).toEqual({ ok: true });
    expect(await category([refund.id], "food", false)).toEqual({ ok: true });
    expect(await getMappings("a")).toEqual(mappings);
    const categorized = await runs.getCategorize("a", "card-a");
    if (categorized.kind !== "run") throw new Error("Expected upload");
    expect(categorized.rows.map(row => [row.envelopeId, row.categorySource])).toEqual([
      ["food", null], ["utilities", null], ["utilities", null],
    ]);
    await check("Split ready", 1000, 0);
    expect(await category([shop.id, refund.id], "utilities", true)).toEqual({ ok: true });
    expect((await getMappings("a")).rows.map(row => [row.text, row.envelopeId]).sort()).toEqual([
      ["Example refund", "utilities"], ["Example shop", "utilities"],
    ]);
    expect(await runs.markRunDone("a", "card-a", loaded.run.id)).toEqual({ ok: true });
    await check("Done", 1000, 0);
    expect(await category([refund.id, shop.id], "utilities", false)).toEqual({ ok: true });
    await check("Split ready", 1000, 0);
    expect(await runs.markRunDone("a", "card-a", loaded.run.id)).toEqual({ ok: true });
    expect(await open(ids, true)).toEqual({ ok: true });
    await check("Split ready", 1000, 0);

    const payment = await runs.recordPayment("a", "card-a", loaded.run.id, { accountId: "bank-a", tagId: null, date: "2026-12-04" });
    expect(payment).toMatchObject({ ok: true });
    const ledgerBefore = await ledger.getTransactions("a");
    const logsBefore = await ledger.getChangeLog("a");
    expect(await open([shop.id], false)).toEqual({ ok: true });
    await check("Reconcile", 0, 1000);
    expect(await open([shop.id], true)).toEqual({ ok: true });
    expect(await category([shop.id], "food")).toEqual({ ok: true });
    expect(await ledger.getTransactions("a")).toEqual(ledgerBefore);
    expect(await ledger.getChangeLog("a")).toEqual(logsBefore);
    expect((await data(client, "get_card_upload", { cardId: "card-a" })).upload.paymentRecorded).toBe(true);
  } finally {
    await client.close();
  }
});

it("refuses both row tools atomically for empty, stale, other-card and foreign rows, and refuses closed rows or foreign categories", async () => {
  await database.insert(schema.card).values([
    { id: "card-a", userId: "a", name: "Example Amex", format: "amex" },
    { id: "other-a", userId: "a", name: "Other Amex", format: "amex" },
    { id: "empty-a", userId: "a", name: "Empty Amex", format: "amex" },
    { id: "card-b", userId: "b", name: "Foreign Amex", format: "amex" },
  ]);
  const csv = "Date,Description,Amount\n12/01/2026,Example shop,10.00\n12/02/2026,Example refund,-2.00";
  await runs.loadRun("a", "card-a", csv, 800);
  const old = await runs.getReconcile("a", "card-a");
  if (old.kind !== "run") throw new Error("Expected upload");
  await runs.loadRun("a", "card-a", csv, 800);
  await runs.loadRun("a", "other-a", csv, 800);
  await runs.loadRun("b", "card-b", csv, 800);
  const current = await runs.getReconcile("a", "card-a");
  const other = await runs.getReconcile("a", "other-a");
  const foreign = await runs.getReconcile("b", "card-b");
  if (current.kind !== "run" || other.kind !== "run" || foreign.kind !== "run") throw new Error("Expected uploads");
  const [opened, closed] = current.rows;
  await runs.setRowOpen("a", "card-a", opened.id, true);
  await runs.setRowEnvelope("a", "card-a", opened.id, "food");
  await runs.setRowOpen("a", "other-a", other.rows[0].id, true);
  await runs.setRowOpen("b", "card-b", foreign.rows[0].id, true);
  const client = await connect(await requiredKey("a"));
  const cases: Array<{ cardId: string; rowIds: string[] }> = [
    { cardId: "card-a", rowIds: [] },
    ...[old.rows[0].id, other.rows[0].id, foreign.rows[0].id, "missing"].map(id => ({
      cardId: "card-a", rowIds: [opened.id, id],
    })),
    { cardId: "card-b", rowIds: [foreign.rows[0].id] },
    { cardId: "empty-a", rowIds: [opened.id] },
    { cardId: "missing", rowIds: [opened.id] },
  ];
  try {
    for (const args of cases) {
      await refused(client, "set_card_rows_open", { ...args, open: false }, "Record not found.");
      await refused(client, "set_card_rows_category", { ...args, envelopeId: "utilities", remember: true }, "Record not found.");
    }
    await refused(client, "set_card_rows_category", { cardId: "card-a", rowIds: [opened.id, closed.id], envelopeId: "utilities", remember: true }, "Record not found.");
    for (const envelopeId of ["travel", "missing"]) {
      await refused(client, "set_card_rows_category", { cardId: "card-a", rowIds: [opened.id], envelopeId, remember: true }, "Record not found.");
    }
  } finally {
    await client.close();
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

async function refused(client: Client, name: string, args: Record<string, unknown>, message: string) {
  const before = await snapshot(false);
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError).toBe(true);
  expect(result.content).toEqual([{ type: "text", text: message }]);
  expect(await snapshot(false) === before).toBe(true);
}

async function expectMcpLogs(owner = "a") {
  const [{ id: keyId }] = await database.select({ id: schema.mcpKey.id }).from(schema.mcpKey);
  const logs = await ledger.getChangeLog(owner);
  expect(logs.length).toBeGreaterThan(0);
  expect(logs.every((row) => row.actorKind === "mcp" && row.actorId === keyId)).toBe(true);
}

const importedRow = {
  accountId: "bank-a", kind: "expense", date: "2026-12-15", payee: "Example bookstore",
  source: "example-bank", amountCents: -400, lines: [{ envelopeId: "food", amountCents: -400 }],
};

it("previews, saves, skips overlap and refuses stale previews via independent MCP requests", async () => {
  const key = await requiredKey("a");
  const client = await connect(key);
  try {
    const before = { transactions: await ledger.getTransactions("a"), logs: await ledger.getChangeLog("a") };
    const preview = await data(client, "preview_import", {
      rows: [importedRow, { ...importedRow, amountCents: -500 },
        { ...importedRow, payee: "Example market", sourceId: "same-id" },
        { ...importedRow, payee: "Example market", sourceId: "same-id" }, null,
        { ...importedRow, accountId: "bank-b" }],
    });
    expect(preview.rows.map((row: { status: string }) => row.status)).toEqual(["added", "refused", "added", "skipped", "refused", "refused"]);
    expect(preview.rows.every((row: { reason: string }) => row.reason.length > 0)).toBe(true);
    expect(await ledger.getTransactions("a")).toEqual(before.transactions);
    expect(await ledger.getChangeLog("a")).toEqual(before.logs);

    const stale = await data(client, "preview_import", { rows: [importedRow] });
    // These tool requests have independent transports and no server session.
    const saved = await data(client, "save_import", { previewId: preview.previewId });
    expect(saved.transactionIds).toHaveLength(2);
    const added = (await ledger.getTransactions("a")).filter((row) => row.batchId === saved.batchId);
    expect(added.map((row) => row.payee).sort()).toEqual(["Example bookstore", "Example market"]);
    expect(added).toEqual(expect.arrayContaining([
      expect.objectContaining({ ...importedRow, sourceId: null, tagId: "tag-a", cleared: false, notes: "",
        lines: [expect.objectContaining(importedRow.lines[0])] }),
      expect.objectContaining({ ...importedRow, payee: "Example market", sourceId: "same-id", tagId: "tag-a",
        cleared: false, notes: "", lines: [expect.objectContaining(importedRow.lines[0])] }),
    ]));
    const afterSave = await snapshot(false);
    expect(await data(client, "save_import", { previewId: preview.previewId })).toEqual({ ok: true, batchId: null, transactionIds: [] });
    expect(await snapshot(false) === afterSave).toBe(true);
    await refused(client, "save_import", { previewId: stale.previewId }, "The ledger changed since this preview.");
    const overlapping = await data(client, "preview_import", { rows: [importedRow] });
    expect(overlapping.rows[0].status).toBe("skipped");
    await expectMcpLogs();
  } finally {
    await client.close();
  }
});

it("undoes a batch, refuses repeat or protected edits, and reconciles cleared balances via MCP", async () => {
  const client = await connect(await requiredKey("a"));
  try {
    expect(await data(client, "check_balance", { accountId: "bank-a", bankBalanceCents: -300 })).toMatchObject({ clearedBalanceCents: 0, differenceCents: 300 });
    expect(await data(client, "set_transaction_cleared", { id: "split", cleared: true })).toEqual({ ok: true });
    expect(await data(client, "check_balance", { accountId: "bank-a", bankBalanceCents: -300 })).toMatchObject({ clearedBalanceCents: -300, differenceCents: 0 });
    await refused(client, "set_transaction_cleared", { id: "other", cleared: true }, "Record not found.");
    await refused(client, "check_balance", { accountId: "bank-b", bankBalanceCents: 0 }, "Record not found.");
    expect(await data(client, "undo_batch", { batchId: "batch-a" })).toEqual({ ok: true });
    expect(await ledger.getTransaction("a", "split")).toBeNull();
    await refused(client, "undo_batch", { batchId: "batch-a" }, "This batch has already been undone.");
    const preview = await data(client, "preview_import", { rows: [importedRow] });
    const saved = await data(client, "save_import", { previewId: preview.previewId });
    expect(await data(client, "edit_transaction", { id: saved.transactionIds[0], ...importedRow,
      amountCents: -500, lines: [{ envelopeId: "food", amountCents: -500 }] })).toEqual({ ok: true });
    await refused(client, "undo_batch", { batchId: saved.batchId }, "This batch cannot be undone because its transactions have changed.");
    await refused(client, "undo_batch", { batchId: "batch-b" }, "Record not found.");
    await expectMcpLogs();
  } finally {
    await client.close();
  }
});

it("enters, edits and deletes transactions, transfers and adjustments through MCP with ledger refusal reasons", async () => {
  const client = await connect(await requiredKey("a"));
  try {
    const entries = [
      importedRow,
      { ...importedRow, kind: "transfer", otherAccountId: "cash-a", lines: [] },
      { ...importedRow, kind: "adjustment", lines: [{ envelopeId: null, amountCents: -400 }] },
    ];
    for (const entry of entries) {
      const { id } = await data(client, "add_transaction", entry);
      expect(await ledger.getTransaction("a", id)).toMatchObject({ kind: entry.kind, amountCents: -400 });
      expect(await data(client, "edit_transaction", { id, ...entry, payee: "Example revised" })).toEqual({ ok: true });
      expect(await ledger.getTransaction("a", id)).toMatchObject({ payee: "Example revised" });
      expect(await data(client, "delete_transaction", { id })).toEqual({ ok: true });
      expect(await ledger.getTransaction("a", id)).toBeNull();
    }
    await refused(client, "add_transaction", { ...importedRow, amountCents: 100 }, "Transaction lines must sum to the amount.");
    await refused(client, "add_transaction", { ...importedRow, lines: [{ envelopeId: "travel", amountCents: -400 }] }, "Record not found.");
    await refused(client, "edit_transaction", { id: "other", ...importedRow }, "Record not found.");
    await refused(client, "delete_transaction", { id: "other" }, "Record not found.");
    await expectMcpLogs();
  } finally {
    await client.close();
  }
});

it("supports optional account minimums through MCP and refuses invalid values without saving", async () => {
  const client = await connect(await requiredKey("a"));
  try {
    expect(await data(client, "add_account", { name: "Example minimum", kind: "cash", minimumBalanceCents: 2500 })).toEqual({ ok: true });
    const account = (await ledger.getAccounts("a")).find((row) => row.name === "Example minimum")!;
    const saved = async () => {
      expect(await data(client, "get_accounts")).toContainEqual(expect.objectContaining({ id: account.id, minimumBalanceCents: 2500 }));
    };
    await saved();
    expect(await data(client, "edit_account", { id: account.id, name: account.name, kind: account.kind })).toEqual({ ok: true });
    await saved();
    const before = await ledger.getAccounts("a");
    await refused(client, "add_account", { name: "Invalid", kind: "cash", minimumBalanceCents: 0 }, "Enter a positive minimum balance in whole cents.");
    await refused(client, "edit_account", { id: account.id, name: "Invalid edit", kind: "cash", minimumBalanceCents: 1.5 }, "Enter a positive minimum balance in whole cents.");
    expect(await ledger.getAccounts("a")).toEqual(before);
    expect(await data(client, "edit_account", { id: account.id, name: account.name, kind: account.kind, minimumBalanceCents: 3000 })).toEqual({ ok: true });
    expect(await data(client, "get_accounts")).toContainEqual(expect.objectContaining({ id: account.id, minimumBalanceCents: 3000 }));
    expect(await data(client, "edit_account", { id: account.id, name: account.name, kind: account.kind, minimumBalanceCents: null })).toEqual({ ok: true });
    expect(await data(client, "get_accounts")).toContainEqual(expect.objectContaining({ id: account.id, minimumBalanceCents: null }));
  } finally {
    await client.close();
  }
});

it("sets up accounts, tags, assignments and card defaults through MCP with owner checks", async () => {
  await database.insert(schema.card).values([
    { id: "card-a", name: "Example A", format: "amex", userId: "a" },
    { id: "card-b", name: "Example B", format: "amex", userId: "b" },
  ]);
  const client = await connect(await requiredKey("a"));
  try {
    expect(await data(client, "add_tag", { name: "Example added" })).toEqual({ ok: true });
    const tag = (await ledger.getTags("a")).find((row) => row.name === "Example added")!;
    expect(await data(client, "edit_tag", { id: tag.id, name: "Example changed" })).toEqual({ ok: true });
    expect(await data(client, "add_account", { name: "Example savings", kind: "savings", tagId: tag.id })).toEqual({ ok: true });
    const account = (await ledger.getAccounts("a")).find((row) => row.name === "Example savings")!;
    expect(await data(client, "edit_account", { id: account.id, name: "Example renamed", kind: "savings" })).toEqual({ ok: true });
    expect(await data(client, "set_account_tag", { id: account.id, tagId: null })).toEqual({ ok: true });
    expect(await data(client, "set_category_tag", { envelopeId: "food", tagId: tag.id, assigned: true })).toEqual({ ok: true });
    expect(await ledger.getCategoryTags("a")).toContainEqual({ envelopeId: "food", tagId: tag.id });
    expect(await data(client, "set_card_defaults", { id: "card-a", accountId: account.id, tagId: tag.id })).toEqual({ ok: true });
    expect(await ledger.getCardDefaults("a", "card-a")).toEqual({ accountId: account.id, tagId: tag.id });
    await refused(client, "add_account", { name: " ", kind: "checking" }, "Enter a name.");
    await refused(client, "set_category_tag", { envelopeId: "travel", tagId: tag.id, assigned: true }, "Record not found.");
    for (const id of ["card-b"]) {
      await refused(client, "set_card_defaults", { id, accountId: account.id, tagId: tag.id }, "Record not found.");
    }
    await refused(client, "set_card_defaults", { id: "card-a", accountId: "bank-b", tagId: null }, "Record not found.");
    expect(await data(client, "set_card_defaults", { id: "card-a", accountId: null, tagId: null })).toEqual({ ok: true });
    expect(await data(client, "delete_account", { id: account.id })).toEqual({ ok: true });
    expect(await data(client, "delete_tag", { id: tag.id })).toEqual({ ok: true });
    expect(await ledger.getCategoryTags("a")).toEqual([]);
    await expectMcpLogs();
  } finally {
    await client.close();
  }
});

it("serializes concurrent MCP saves, rejects foreign previews, and ignores another owner's changes", async () => {
  const ownerKey = await requiredKey("a");
  const owner = await connect(ownerKey);
  const concurrent = await connect(ownerKey);
  const other = await connect(await requiredKey("b"));
  try {
    const preview = await data(owner, "preview_import", { rows: [importedRow, importedRow] });
    await refused(other, "save_import", { previewId: preview.previewId }, "Record not found.");
    await data(other, "add_tag", { name: "Example separate owner" });
    const results = await Promise.all([owner, concurrent].map((client) =>
      data(client, "save_import", { previewId: preview.previewId })));
    const ids = results.flatMap((result) => result.transactionIds);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(results.filter((result) => result.batchId !== null)).toHaveLength(1);
    expect((await ledger.getTransactions("a")).filter((row) => ids.includes(row.id))).toHaveLength(2);
    const overlap = await data(owner, "preview_import", { rows: [importedRow, importedRow, { ...importedRow, payee: "Example bakery" }] });
    expect(overlap.rows.map((row: { status: string }) => row.status)).toEqual(["skipped", "skipped", "added"]);
    await data(owner, "add_tag", { name: "Example intervening owner change" });
    await refused(owner, "save_import", { previewId: overlap.previewId }, "The ledger changed since this preview.");
  } finally {
    await Promise.all([owner.close(), concurrent.close(), other.close()]);
  }
});

it.each(["amount", "account", "other account", "date", "kind", "lines"] as const)(
  "refuses MCP undo after a protected %s edit without changing the ledger", async (field) => {
    const client = await connect(await requiredKey("a"));
    try {
      const input = field === "other account"
        ? { ...importedRow, kind: "transfer", otherAccountId: "cash-a", lines: [] }
        : importedRow;
      if (field === "other account") await data(client, "add_account", { name: "Example third account", kind: "savings" });
      const third = (await ledger.getAccounts("a")).find((row) => row.name === "Example third account");
      const mutations = {
        amount: { amountCents: -401, lines: [{ envelopeId: "food", amountCents: -401 }] },
        account: { accountId: "cash-a" },
        "other account": { otherAccountId: third?.id },
        date: { date: "2026-12-16" },
        kind: { kind: "adjustment" },
        lines: { lines: [{ envelopeId: "utilities", amountCents: -400 }] },
      };
      const preview = await data(client, "preview_import", { rows: [input] });
      const batch = await data(client, "save_import", { previewId: preview.previewId });
      await data(client, "edit_transaction", { id: batch.transactionIds[0], ...input, ...mutations[field] });
      await refused(client, "undo_batch", { batchId: batch.batchId }, "This batch cannot be undone because its transactions have changed.");
      await expectMcpLogs();
    } finally {
      await client.close();
    }
  });

it("rejects write requests with missing, wrong, revoked and disallowed keys before modifying any data", async () => {
  const revoked = await requiredKey("a");
  const other = await requiredKey("b");
  const replacement = await replaceMcpKey("a");
  if (!replacement) throw new Error("Expected replacement");
  state.allowed.delete("b@example.invalid");
  const before = await snapshot();
  const operation = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "delete_transaction", arguments: { id: "split" } } };
  for (const key of [null, randomBytes(32).toString("hex"), revoked, other]) {
    const response = await POST(request(key, "POST", undefined, operation));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Authentication required." } });
  }
  expect(await snapshot() === before).toBe(true);
});

it("rolls back import saves on audit failure without exposing credentials or database details in tool output", async () => {
  const key = await requiredKey("a");
  const keyHash = createHash("sha256").update(key).digest("hex");
  const client = await connect(key);
  try {
    const preview = await data(client, "preview_import", { rows: [importedRow] });
    await pool.query(`create function fail_mcp_audit() returns trigger language plpgsql as $$
      begin if NEW.entity = 'transaction' then raise exception 'synthetic internal database detail'; end if; return NEW; end $$;
      create trigger fail_mcp_audit before insert on change_log for each row execute function fail_mcp_audit()`);
    const before = await snapshot(false);
    try {
      const result = await client.callTool({ name: "save_import", arguments: { previewId: preview.previewId } });
      const serialized = JSON.stringify(result);
      expect(serialized.includes(key) || serialized.includes(keyHash) || serialized.includes("synthetic internal database detail")).toBe(false);
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([{ type: "text", text: "Unable to process budget operation." }]);
      expect(await snapshot(false) === before).toBe(true);
    } finally {
      await pool.query("drop trigger fail_mcp_audit on change_log; drop function fail_mcp_audit()");
    }
    // Failure did not consume the preview.
    const saved = await data(client, "save_import", { previewId: preview.previewId });
    expect(saved.transactionIds).toHaveLength(1);
    expect(JSON.stringify(saved).includes(key) || JSON.stringify(saved).includes(keyHash)).toBe(false);
    const logs = await ledger.getChangeLog("a");
    expect(JSON.stringify(logs).includes(key) || JSON.stringify(logs).includes(keyHash)).toBe(false);
    await expectMcpLogs();
  } finally {
    await client.close();
  }
});

it("reimports a deleted legacy source without counting an explicitly matched sibling", async () => {
  await database.insert(schema.ledgerTransaction).values({
    id: "legacy-b", userId: "a", batchId: "batch-a", accountId: "bank-a", kind: "expense", date: importedRow.date, payee: importedRow.payee, source: importedRow.source, amountCents: importedRow.amountCents, sourceId: "B",
  });
  const client = await connect(await requiredKey("a"));
  try {
    const preview = await data(client, "preview_import", { rows: [{ ...importedRow, sourceId: "A" }, { ...importedRow, sourceId: "B" }] });
    expect(preview.rows.map((row: { status: string }) => row.status)).toEqual(["added", "skipped"]);
    expect((await data(client, "save_import", { previewId: preview.previewId })).transactionIds).toHaveLength(1);
  } finally { await client.close(); }
});

it("skips overlapping legacy rows with empty and omitted source IDs", async () => {
  await database.insert(schema.ledgerTransaction).values([
    { id: "legacy-empty", userId: "a", batchId: "batch-a", accountId: "bank-a", kind: "expense", date: importedRow.date, payee: importedRow.payee, source: importedRow.source, amountCents: importedRow.amountCents, sourceId: "" },
    { id: "legacy-null", userId: "a", batchId: "batch-a", accountId: "bank-a", kind: "expense", date: importedRow.date, payee: "Other", source: importedRow.source, amountCents: importedRow.amountCents, sourceId: null },
  ]);
  const client = await connect(await requiredKey("a"));
  try {
    const preview = await data(client, "preview_import", { rows: [{ ...importedRow, sourceId: "" }, { ...importedRow, payee: "Other" }] });
    expect(preview.rows.map((row: { status: string }) => row.status)).toEqual(["skipped", "skipped"]);
    expect((await data(client, "save_import", { previewId: preview.previewId })).transactionIds).toHaveLength(0);
  } finally { await client.close(); }
});

it("classifies malformed references individually and preserves ledger refusal messages", async () => {
  const client = await connect(await requiredKey("a"));
  try {
    const malformed = [
      { ...importedRow, accountId: "bad\0id" },
      { ...importedRow, tagId: "bad\0id" },
      { ...importedRow, kind: "transfer", otherAccountId: "bad\0id", lines: [] },
      { ...importedRow, lines: [{ envelopeId: "bad\0id", amountCents: -400 }] },
    ];
    const preview = await data(client, "preview_import", { rows: [...malformed, importedRow] });
    expect(preview.rows.map((row: { status: string }) => row.status)).toEqual(["refused", "refused", "refused", "refused", "added"]);
    await refused(client, "add_account", { name: "Example", kind: "invalid" }, "Choose an account kind.");
    await refused(client, "add_transaction", { ...importedRow, kind: "invalid" }, "Choose a transaction kind.");
  } finally { await client.close(); }
});

it("refuses cleared changes to foreign category lines and ignores unrelated balance overflow", async () => {
  await pool.query('UPDATE transaction_line SET envelope_id = $1 WHERE transaction_id = $2 AND position = 0', ["travel", "split"]);
  await database.insert(schema.ledgerTransaction).values([
    { id: "large-1", userId: "a", accountId: "cash-a", date: "2026-12-01", kind: "income", amountCents: Number.MAX_SAFE_INTEGER, payee: "Example", source: "manual", cleared: true },
    { id: "large-2", userId: "a", accountId: "cash-a", date: "2026-12-01", kind: "income", amountCents: 1, payee: "Example", source: "manual", cleared: true },
  ]);
  const client = await connect(await requiredKey("a"));
  try {
    await refused(client, "set_transaction_cleared", { id: "split", cleared: true }, "Record not found.");
    expect(await data(client, "check_balance", { accountId: "bank-a", bankBalanceCents: 0 })).toMatchObject({ clearedBalanceCents: 0, differenceCents: 0 });
  } finally { await client.close(); }
});

it("sets, reads and removes authenticated dated targets through MCP", async () => {
  const client = await connect(await requiredKey("a"));
  try {
    const target = { envelopeId: "food", effectiveDate: "2026-12-01", amountCents: 60000, cadence: "monthly", dueDate: "2026-12-31" };
    expect(await data(client, "set_category_target", target)).toEqual({ ok: true });
    expect(await data(client, "set_category_target", { ...target, effectiveDate: "2027-01-01", amountCents: 50000 })).toEqual({ ok: true });
    expect(await data(client, "set_category_target", { ...target, effectiveDate: "2027-01-01", amountCents: 30000 })).toEqual({ ok: true });
    const read = (asOf: string) => data(client, "get_category_targets", { envelopeId: "food", asOf });
    const december = await read("2026-12-21");
    expect(december.categories[0].target).toMatchObject({ amountCents: 60000, progress: { dueDate: "2026-12-31", expectedCents: 40645 } });
    expect(december.categories[0].history.map((entry: { amountCents: number }) => entry.amountCents)).toEqual([60000, 30000]);
    expect((await read("2027-01-15")).categories[0].target.amountCents).toBe(30000);
    expect(await data(client, "remove_category_target", { envelopeId: "food", effectiveDate: "2027-01-01" })).toEqual({ ok: true });
    expect((await read("2027-01-15")).categories[0].target.amountCents).toBe(60000);
    expect(await data(client, "remove_category_target", { envelopeId: "food", effectiveDate: "2026-12-01" })).toEqual({ ok: true });
    expect((await read("2027-01-15")).categories[0].target).toBeNull();
    await refused(client, "set_category_target", { ...target, envelopeId: "travel" }, "Category not found.");
    await refused(client, "remove_category_target", { envelopeId: "travel", effectiveDate: target.effectiveDate }, "Category not found.");
    await refused(client, "set_category_target", { ...target, amountCents: 0 }, "Enter a positive whole number of cents.");
    await refused(client, "set_category_target", { ...target, effectiveDate: "2026-02-30" }, "Choose a valid effective date.");
    await refused(client, "set_category_target", { ...target, cadence: "daily" }, "Choose a valid cadence.");
    await refused(client, "set_category_target", { ...target, startDate: "2026-11-01" }, "Only goals can have a valid start date.");
    expect((await data(client, "get_category_targets", { envelopeId: "travel" })).categories).toEqual([]);
    await expectMcpLogs();
  } finally {
    await client.close();
  }
});

it("reads and deletes owner fills and reads and changes the fills-per-month setting through MCP", async () => {
  const client = await connect(await requiredKey("a"));
  const other = await connect(await requiredKey("b"));
  try {
    const before = await data(client, "get_balances");
    const result = await saveFill("a", { kind: "user", id: "a" }, {
      name: "Example fill", date: "2026-12-03", depositId: "income",
      lines: [{ envelopeId: "food", amountCents: 101 }],
    });
    expect(result).toMatchObject({ ok: true });
    if (!("id" in result)) throw new Error("Expected fill ID");
    expect(await data(client, "get_fills")).toEqual([expect.objectContaining({
      id: result.id, depositId: "income", lines: [expect.objectContaining({ envelopeId: "food", amountCents: 101 })],
    })]);
    expect(await data(other, "get_fills")).toEqual([]);
    await refused(other, "delete_fill", { id: result.id }, "Record not found.");
    expect(await data(client, "delete_fill", { id: result.id })).toEqual({ ok: true });
    expect(await data(client, "get_balances")).toEqual(before);
    expect(await data(client, "get_fills_per_month")).toEqual({ fillsPerMonth: 2 });
    expect(await data(client, "set_fills_per_month", { fillsPerMonth: 3 })).toEqual({ ok: true });
    expect(await data(client, "get_fills_per_month")).toEqual({ fillsPerMonth: 3 });
    expect(await data(other, "get_fills_per_month")).toEqual({ fillsPerMonth: 2 });
    for (const fillsPerMonth of [0, -1, 1.5]) {
      await refused(client, "set_fills_per_month", { fillsPerMonth }, "Enter a whole number of fills per month, at least 1.");
    }
    expect(await data(client, "get_fills_per_month")).toEqual({ fillsPerMonth: 3 });
    const logs = await ledger.getChangeLog("a");
    expect(logs).toContainEqual(expect.objectContaining({ entity: "fill", entityId: result.id, actorKind: "mcp", after: null }));
    expect(logs).toContainEqual(expect.objectContaining({ entity: "budget_setting", actorKind: "mcp", before: { fillsPerMonth: 2 }, after: { fillsPerMonth: 3 } }));
  } finally {
    await client.close();
    await other.close();
  }
});

it("refuses fill deletion atomically when it would make Available exceed the supported range", async () => {
  // Isolate a single account and category for the exact boundary case.
  await database.delete(schema.ledgerTransaction);
  const actor = { kind: "user", id: "a" } as const;
  const base = { accountId: "bank-a", date: "2026-12-03", payee: "Example boundary", source: "manual" };
  expect(await ledger.addTransaction("a", { ...base, kind: "income", amountCents: Number.MAX_SAFE_INTEGER,
    lines: [{ envelopeId: null, amountCents: Number.MAX_SAFE_INTEGER }] }, actor)).toMatchObject({ ok: true });
  expect(await ledger.addTransaction("a", { ...base, kind: "expense", amountCents: -1,
    lines: [{ envelopeId: "food", amountCents: -1 }] }, actor)).toMatchObject({ ok: true });
  const fill = await saveFill("a", actor, { name: "Example fill", date: base.date, depositId: null,
    lines: [{ envelopeId: "food", amountCents: 1 }] });
  expect(fill).toMatchObject({ ok: true });
  if (!("id" in fill)) throw new Error("Expected fill ID");
  expect(await ledger.addTransaction("a", { ...base, kind: "income", amountCents: 1,
    lines: [{ envelopeId: null, amountCents: 1 }] }, actor)).toMatchObject({ ok: true });
  const client = await connect(await requiredKey("a"));
  try {
    const before = await data(client, "get_balances");
    expect(before.availableCents).toBe(Number.MAX_SAFE_INTEGER);
    await refused(client, "delete_fill", { id: fill.id }, "Calculated balance exceeds the supported whole-cent range.");
    expect(await data(client, "get_balances")).toEqual(before);
    expect(await data(client, "get_fills")).toEqual([expect.objectContaining({ id: fill.id })]);
  } finally {
    await client.close();
  }
});

it("refuses fill creation atomically when a category balance would exceed the supported range", async () => {
  await database.delete(schema.ledgerTransaction);
  const actor = { kind: "user", id: "a" } as const;
  const base = { date: "2026-12-03", payee: "Example boundary", source: "manual", kind: "income" as const };
  expect(await ledger.addTransaction("a", { ...base, accountId: "bank-a", amountCents: Number.MAX_SAFE_INTEGER,
    lines: [{ envelopeId: "food", amountCents: Number.MAX_SAFE_INTEGER }] }, actor)).toMatchObject({ ok: true });
  expect(await ledger.addTransaction("a", { ...base, accountId: "cash-a", amountCents: 1,
    lines: [{ envelopeId: null, amountCents: 1 }] }, actor)).toMatchObject({ ok: true });
  const before = await snapshot(false);
  expect((await ledger.getBalances("a")).availableCents).toBe(1);
  expect(await saveFill("a", actor, { name: "Example fill", date: base.date, depositId: null,
    lines: [{ envelopeId: "food", amountCents: 1 }] })).toEqual({ error: "Calculated balance exceeds the supported whole-cent range." });
  expect(await snapshot(false)).toBe(before);
});

it("creates, renames, moves and deletes folders and categories through MCP with key-attributed audits", async () => {
  const client = await connect(await requiredKey("a"));
  try {
    const root = await data(client, "add_folder", { name: "Example root", parentFolderId: null });
    const nested = await data(client, "add_folder", { name: "Example nested", parentFolderId: root.id });
    const category = await data(client, "add_category", { name: "Example category", folderId: nested.id });
    for (const result of [root, nested, category]) expect(result).toEqual({ ok: true, id: expect.any(String) });
    let tree = await data(client, "get_categories");
    expect(tree.folders).toEqual(expect.arrayContaining([
      { id: root.id, name: "Example root", parentFolderId: null },
      { id: nested.id, name: "Example nested", parentFolderId: root.id },
    ]));
    expect(tree.envelopes).toContainEqual({ id: category.id, name: "Example category", folderId: nested.id });

    expect(await data(client, "edit_folder", { id: nested.id, name: "Moved folder", parentFolderId: "folder-a" })).toEqual({ ok: true });
    tree = await data(client, "get_categories");
    expect(tree.folders).toContainEqual({ id: nested.id, name: "Moved folder", parentFolderId: "folder-a" });
    expect(tree.envelopes).toContainEqual({ id: category.id, name: "Example category", folderId: nested.id });
    expect(await data(client, "edit_folder", { id: nested.id, name: "Moved again", parentFolderId: null })).toEqual({ ok: true });
    expect(await data(client, "edit_category", { envelopeId: category.id, name: "Moved category", folderId: root.id })).toEqual({ ok: true });
    expect((await data(client, "get_categories")).envelopes).toContainEqual({ id: category.id, name: "Moved category", folderId: root.id });
    expect(await data(client, "edit_category", { envelopeId: category.id, name: "Top category", folderId: null })).toEqual({ ok: true });
    tree = await data(client, "get_categories");
    expect(tree.folders).toContainEqual({ id: nested.id, name: "Moved again", parentFolderId: null });
    expect(tree.envelopes).toContainEqual({ id: category.id, name: "Top category", folderId: null });
    expect(await data(client, "delete_folder", { id: root.id })).toEqual({ ok: true });
    expect(await data(client, "delete_folder", { id: nested.id })).toEqual({ ok: true });
    expect(await data(client, "delete_category", { envelopeId: category.id })).toEqual({ ok: true });
    tree = await data(client, "get_categories");
    expect(tree.folders).toEqual([{ id: "folder-a", name: "Home", parentFolderId: null }]);
    expect(tree.envelopes).toHaveLength(2);
    await expectMcpLogs();
    const logs = await ledger.getChangeLog("a");
    expect(logs).toHaveLength(10);
    expect(logs).toContainEqual(expect.objectContaining({ entity: "envelope", entityId: category.id, after: null, before: expect.objectContaining({ name: "Top category" }) }));
  } finally {
    await client.close();
  }
});

it("refuses incomplete edits, invalid tree changes, foreign records and in-use deletes without changing budget data", async () => {
  const client = await connect(await requiredKey("a"));
  try {
    for (const [name, args] of [
      ["edit_folder", { id: "folder-a", name: "New" }],
      ["edit_folder", { id: "folder-a", parentFolderId: null }],
      ["edit_category", { envelopeId: "food", name: "New" }],
      ["edit_category", { envelopeId: "food", folderId: null }],
    ] as const) {
      const before = await snapshot(false);
      expect((await client.callTool({ name, arguments: args })).isError).toBe(true);
      expect(await snapshot(false)).toBe(before);
    }
    const unused = await data(client, "add_category", { name: "Example mapped", folderId: null });
    await database.insert(schema.payeeMapping).values({ id: "example-mapping", text: "Example shop", envelopeId: unused.id, userId: "a" });
    const child = await data(client, "add_folder", { name: "Example child", parentFolderId: "folder-a" });
    await refused(client, "add_folder", { name: "", parentFolderId: null }, "Enter a name.");
    await refused(client, "edit_folder", { id: child.id, name: "", parentFolderId: null }, "Enter a name.");
    await refused(client, "add_category", { name: "", folderId: null }, "Enter a name.");
    await refused(client, "edit_category", { envelopeId: "food", name: "", folderId: null }, "Enter a name.");
    await refused(client, "add_folder", { name: "Home", parentFolderId: null }, "A folder with that name is already in this folder.");
    await refused(client, "edit_folder", { id: child.id, name: "Home", parentFolderId: null }, "A folder with that name is already in this folder.");
    await refused(client, "add_category", { name: "Food", folderId: "folder-a" }, "A category with that name is already in this folder.");
    await refused(client, "edit_category", { envelopeId: unused.id, name: "Food", folderId: "folder-a" }, "A category with that name is already in this folder.");
    for (const parentFolderId of ["folder-a", child.id]) {
      await refused(client, "edit_folder", { id: "folder-a", name: "Home", parentFolderId }, "A folder can't move into itself or a folder inside it.");
    }
    await refused(client, "delete_folder", { id: "folder-a" }, "This folder isn't empty. Move or delete what's in it first.");
    await refused(client, "delete_category", { envelopeId: unused.id }, "This category is used by a mapping and can't be deleted.");
    await refused(client, "edit_folder", { id: "folder-b", name: "Foreign", parentFolderId: null }, "Record not found.");
    await refused(client, "delete_folder", { id: "folder-b" }, "Record not found.");
    await refused(client, "add_category", { name: "Foreign", folderId: "folder-b" }, "Record not found.");
  } finally {
    await client.close();
  }
});

async function mergeFixture(client: Client) {
  const source = (await data(client, "add_category", { name: "Example source", folderId: "folder-a" })).id as string;
  const target = (await data(client, "add_category", { name: "Example destination", folderId: null })).id as string;
  expect(await addCard("a", { name: "Example card", format: "amex" })).toEqual({ ok: true });
  const [card] = await getCards("a");
  const csv = "Date,Description,Amount\n11/13/2026,Example shop,10\n11/14/2026,Example shop,20\n11/15/2026,Example shop,99";
  expect(await runs.loadRun("a", card.id, csv, 3000)).toEqual({ ok: true });
  let loaded = await runs.getReconcile("a", card.id);
  if (loaded.kind !== "run") throw new Error("Expected run");
  const row = loaded.rows.find(row => row.amountCents === 1000)!;
  expect(await runs.setRowOpen("a", card.id, row.id, true)).toEqual({ ok: true });
  expect(await runs.setRowEnvelope("a", card.id, row.id, source, true)).toEqual({ ok: true });
  expect(await addNote("a", { text: "Example shop", envelopeId: source, amount: "20", date: "2026-11-14" })).toEqual({ ok: true });
  // Reload with the app's saved mapping and note to exercise category provenance.
  expect(await runs.loadRun("a", card.id, csv, 3000)).toEqual({ ok: true });
  loaded = await runs.getReconcile("a", card.id);
  if (loaded.kind !== "run") throw new Error("Expected run");
  for (const item of loaded.rows.filter(row => row.amountCents !== 9900)) {
    expect(await runs.setRowOpen("a", card.id, item.id, true)).toEqual({ ok: true });
  }
  expect(await runs.markRunDone("a", card.id, loaded.run.id)).toEqual({ ok: true });
  expect(await data(client, "set_category_tag", { envelopeId: source, tagId: "tag-a", assigned: true })).toEqual({ ok: true });
  const otherTag = await ledger.addTag("a", { name: "Example destination tag" });
  expect(otherTag).toEqual({ ok: true });
  const targetTag = (await ledger.getTags("a")).find(tag => tag.name === "Example destination tag")!;
  expect(await data(client, "set_category_tag", { envelopeId: target, tagId: targetTag.id, assigned: true })).toEqual({ ok: true });
  expect(await data(client, "set_category_target", { envelopeId: target, effectiveDate: "2026-12-01", amountCents: 3000, cadence: "monthly" })).toEqual({ ok: true });
  return { source, target, cardId: card.id, targetTagId: targetTag.id };
}

it("merges mappings, notes and current card rows atomically, preserving split, completion and destination settings", async () => {
  const client = await connect(await requiredKey("a"));
  try {
    const { source, target, cardId, targetTagId } = await mergeFixture(client);
    const before = await runs.getReconcile("a", cardId);
    if (before.kind !== "run") throw new Error("Expected run");
    expect(before.rows.map(row => row.categorySource).sort()).toEqual(["mapping", "mapping", "note"]);
    const splitBefore = await runs.getSplit("a", cardId);
    expect(splitBefore).toMatchObject({ run: { step: "Done", balanceCents: 3000, openTotalCents: 3000 }, categories: [{ id: source, amountCents: 3000 }] });
    const mappings = (await getMappings("a")).rows;
    const notes = (await getNotes("a")).rows;
    expect(mappings).toHaveLength(1);
    expect(notes).toHaveLength(1);
    const destination = (await getBudgetTree("a")).envelopes.find(row => row.id === target);
    const targets = await data(client, "get_category_targets", { envelopeId: target, asOf: "2026-12-15" });
    const preview = await data(client, "preview_import", { rows: [importedRow] });

    expect(await data(client, "merge_category", { sourceEnvelopeId: source, targetEnvelopeId: target })).toEqual({ ok: true });
    const after = await runs.getReconcile("a", cardId);
    expect(after).toEqual({ ...before, rows: before.rows.map(row => ({ ...row, envelopeId: target })) });
    const split = await runs.getSplit("a", cardId);
    expect(split).toMatchObject({ run: { step: "Done", balanceCents: 3000, openTotalCents: 3000 }, categories: [{ id: target, amountCents: 3000 }], totalCents: 3000 });
    expect((await getMappings("a")).rows).toEqual(mappings.map(row => ({ ...row, envelopeId: target })));
    expect((await getNotes("a")).rows).toEqual(notes.map(row => ({ ...row, envelopeId: target })));
    const tree = await data(client, "get_categories");
    expect(tree.envelopes.find((row: { id: string }) => row.id === source)).toBeUndefined();
    expect(tree.envelopes.find((row: { id: string }) => row.id === target)).toEqual(destination);
    expect(await data(client, "get_category_targets", { envelopeId: target, asOf: "2026-12-15" })).toEqual(targets);
    expect(await database.select().from(schema.categoryTag)).toEqual([{ envelopeId: target, tagId: targetTagId }]);
    await refused(client, "save_import", { previewId: preview.previewId }, "The ledger changed since this preview.");

    const [{ id: keyId }] = await database.select({ id: schema.mcpKey.id }).from(schema.mcpKey);
    const logs = await ledger.getChangeLog("a");
    expect(logs).toEqual(expect.arrayContaining([
      expect.objectContaining({ entity: "envelope", entityId: source, actorKind: "mcp", actorId: keyId, after: null }),
      expect.objectContaining({ entity: "category_tag", actorKind: "mcp", actorId: keyId, before: { envelopeId: source, tagId: "tag-a" }, after: null }),
      expect.objectContaining({
        entity: "envelope_merge", entityId: source, actorKind: "mcp", actorId: keyId,
        before: expect.objectContaining({ source: expect.objectContaining({ id: source }), target: expect.objectContaining({ id: target }),
          mappings: [expect.objectContaining({ id: mappings[0].id, envelopeId: source })],
          notes: [expect.objectContaining({ id: notes[0].id, envelopeId: source })],
          rows: expect.arrayContaining(before.rows.map(row => expect.objectContaining({ id: row.id, envelopeId: source }))) }),
        after: expect.objectContaining({ source: null, target: expect.objectContaining({ id: target }),
          mappings: [expect.objectContaining({ id: mappings[0].id, envelopeId: target })],
          notes: [expect.objectContaining({ id: notes[0].id, envelopeId: target })],
          rows: expect.arrayContaining(before.rows.map(row => expect.objectContaining({ id: row.id, envelopeId: target }))) }),
      }),
    ]));
  } finally { await client.close(); }
});

it("refuses merge blockers, self and foreign categories without changing either owner", async () => {
  const client = await connect(await requiredKey("a"));
  try {
    const target = (await data(client, "add_category", { name: "Example destination", folderId: null })).id;
    const merge = (sourceEnvelopeId: string, targetEnvelopeId: string, message: string) => refused(client, "merge_category", { sourceEnvelopeId, targetEnvelopeId }, message);
    await merge("travel", target, "Record not found.");
    await merge(target, "travel", "Record not found.");
    await merge("travel", "travel", "Record not found.");
    await merge(target, target, "A category can't be merged into itself.");
    await merge("food", target, "This category is used by a transaction and can't be merged.");
    const fillCategory = (await data(client, "add_category", { name: "Example fill category", folderId: null })).id;
    expect(await saveFill("a", { kind: "user", id: "a" }, { name: "Example fill", date: "2026-12-03", depositId: "income", lines: [{ envelopeId: fillCategory, amountCents: 100 }] })).toMatchObject({ ok: true });
    await merge(fillCategory, target, "This category is used by a fill and can't be merged.");
    const targetCategory = (await data(client, "add_category", { name: "Example target category", folderId: null })).id;
    expect(await data(client, "set_category_target", { envelopeId: targetCategory, effectiveDate: "2027-01-01", amountCents: 100, cadence: "monthly" })).toEqual({ ok: true });
    await merge(targetCategory, target, "This category has a target and can't be merged.");
    const foreignMappingCategory = (await data(client, "add_category", { name: "Example inconsistent category", folderId: null })).id;
    await database.insert(schema.payeeMapping).values({ id: "foreign-mapping", text: "Example foreign mapping", userId: "b", envelopeId: foreignMappingCategory });
    await merge(foreignMappingCategory, target, "This category is used by an inaccessible mapping and can't be merged.");
    const foreignNoteCategory = (await data(client, "add_category", { name: "Example inconsistent note category", folderId: null })).id;
    await database.insert(schema.transactionNote).values({ id: "foreign-note", text: "Example foreign note", userId: "b", envelopeId: foreignNoteCategory, date: "2026-12-01", amountCents: 100 });
    await merge(foreignNoteCategory, target, "This category is used by an inaccessible note and can't be merged.");
    const foreignRowCategory = (await data(client, "add_category", { name: "Example inconsistent row category", folderId: null })).id;
    await database.insert(schema.card).values({ id: "foreign-card", userId: "b", name: "Example foreign card", format: "amex" });
    await database.insert(schema.run).values({ id: "foreign-run", cardId: "foreign-card", balanceCents: 100 });
    await database.insert(schema.runRow).values({ id: "foreign-row", runId: "foreign-run", position: 0, date: "2026-12-01", description: "Example foreign row", amountCents: 100, open: true, envelopeId: foreignRowCategory });
    await merge(foreignRowCategory, target, "This category is used in an inaccessible card's latest run and can't be merged.");
    const foreignTagCategory = (await data(client, "add_category", { name: "Example inconsistent tag category", folderId: null })).id;
    await database.insert(schema.categoryTag).values({ envelopeId: foreignTagCategory, tagId: "tag-b" });
    await merge(foreignTagCategory, target, "This category is linked to an inaccessible tag and can't be merged.");
  } finally { await client.close(); }
});

it("rolls back all merge changes when the merge audit entry fails", async () => {
  const client = await connect(await requiredKey("a"));
  try {
    const { source, target } = await mergeFixture(client);
    await pool.query(`create function fail_merge_log() returns trigger language plpgsql as $$begin
      if new.entity = 'envelope_merge' then raise exception 'synthetic audit failure'; end if; return new; end;$$;
      create trigger fail_merge_log before insert on change_log for each row execute function fail_merge_log()`);
    try {
      await refused(client, "merge_category", { sourceEnvelopeId: source, targetEnvelopeId: target }, "Unable to process budget operation.");
    } finally {
      await pool.query("drop trigger fail_merge_log on change_log; drop function fail_merge_log()");
    }
  } finally { await client.close(); }
});


it("refuses MCP category deletion with a legacy foreign tag link without changing either owner's data", async () => {
  const client = await connect(await requiredKey("a"));
  try {
    const { id } = await data(client, "add_category", { name: "Example inconsistent category", folderId: null });
    await database.insert(schema.categoryTag).values({ envelopeId: id, tagId: "tag-b" });
    await refused(client, "delete_category", { envelopeId: id }, "This category is linked to an inaccessible tag and can't be deleted.");
  } finally {
    await client.close();
  }
});
