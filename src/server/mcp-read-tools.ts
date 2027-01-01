import "server-only";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { getFills, getFillsPerMonth } from "./fill-operations-db";
import { getCategoryTargets } from "./target-operations-db";
import { getBudgetTree } from "./budget-operations-db";
import { getAccounts, getBalances, getBatches, getTags, getTransactions } from "./ledger-operations-db";

import { getCardsForMcp, getCardUpload } from "./run-operations-db";

const date = z.iso.date().refine((value) => !value.startsWith("0000-"));
const transactionFilters = z.strictObject({
  accountId: z.string().optional().describe("Account ID, including either account on a transfer"),
  from: date.optional().describe("First calendar date, inclusive (YYYY-MM-DD)"),
  to: date.optional().describe("Last calendar date, inclusive (YYYY-MM-DD)"),
  categoryId: z.string().optional().describe("Category ID on any transaction line"),
  tagId: z.string().optional().describe("Transaction tag ID"),
});

async function readResult(read: () => Promise<unknown>, notFound = false): Promise<CallToolResult> {
  try {
    const result = await read();
    if (notFound && result === null) return { isError: true, content: [{ type: "text", text: "Record not found." }] };
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  } catch {
    // Database errors can include query parameters. Only a fixed error crosses MCP.
    return { isError: true, content: [{ type: "text", text: "Unable to read budget data." }] };
  }
}

const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

/** Each transport gets its own authenticated owner's server and tool callbacks. */
export function createReadMcpServer(userId: string) {
  const server = new McpServer({ name: "envelope-budgeting", version: "0.1.0" });
  server.registerTool("get_fills", {
    description: "Read saved fills with envelope amounts and optional deposit ID.",
    inputSchema: z.strictObject({}), annotations,
  }, () => readResult(() => getFills(userId)));
  server.registerTool("get_fills_per_month", {
    description: "Read the budget fills-per-month setting.",
    inputSchema: z.strictObject({}), annotations,
  }, () => readResult(() => getFillsPerMonth(userId)));
  server.registerTool("get_accounts", {
    description: "Read budget accounts.", inputSchema: z.strictObject({}), annotations,
  }, () => readResult(() => getAccounts(userId)));
  server.registerTool("get_categories", {
    description: "Read the category tree, including folders.", inputSchema: z.strictObject({}), annotations,
  }, () => readResult(() => getBudgetTree(userId)));
  server.registerTool("get_category_targets", {
    description: "Read category target history and the effective target, resolved due date and expected progress as of a calendar date. Defaults to today in America/Chicago.",
    inputSchema: z.strictObject({ envelopeId: z.string().optional(), asOf: date.optional() }), annotations,
  }, ({ envelopeId, asOf }) => readResult(() => getCategoryTargets(userId, asOf, envelopeId)));
  server.registerTool("get_tags", {
    description: "Read budget tags.", inputSchema: z.strictObject({}), annotations,
  }, () => readResult(() => getTags(userId)));
  server.registerTool("get_balances", {
    description: "Read calculated account and category balances, cleared balances and Available in whole cents.",
    inputSchema: z.strictObject({}), annotations,
  }, () => readResult(() => getBalances(userId)));
  server.registerTool("get_batches", {
    description: "Read transaction import batches.", inputSchema: z.strictObject({}), annotations,
  }, () => readResult(() => getBatches(userId)));
  server.registerTool("get_transactions", {
    description: "Read complete transactions with optional conjunctive filters.", inputSchema: transactionFilters, annotations,
  }, (filters) => readResult(async () => {
    const transactions = await getTransactions(userId);
    return transactions.filter((row) =>
      (filters.accountId === undefined || row.accountId === filters.accountId || row.otherAccountId === filters.accountId) &&
      (filters.from === undefined || row.date >= filters.from) &&
      (filters.to === undefined || row.date <= filters.to) &&
      (filters.categoryId === undefined || row.lines.some((line) => line.envelopeId === filters.categoryId)) &&
      (filters.tagId === undefined || row.tagId === filters.tagId));
  }));
  server.registerTool("get_cards", {
    description: "Read cards and current upload status.", inputSchema: z.strictObject({}), annotations,
  }, () => readResult(() => getCardsForMcp(userId)));
  server.registerTool("get_card_upload", {
    description: "Read a card and its current upload rows and category totals.",
    inputSchema: z.strictObject({ cardId: z.string() }), annotations,
  }, ({ cardId }) => readResult(() => getCardUpload(userId, cardId), true));
  return server;
}
