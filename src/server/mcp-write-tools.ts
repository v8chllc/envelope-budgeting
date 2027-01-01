import "server-only";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { deleteFill, setFillsPerMonth } from "./fill-operations-db";
import { removeCategoryTarget, setCategoryTarget, type TargetInput } from "./target-operations-db";
import * as budget from "./budget-operations-db";
import * as ledger from "./ledger-operations-db";
import { setRowsEnvelope, setRowsOpen, uploadCardExport, type ReconcileResult } from "./run-operations-db";
import type { LedgerActor } from "./ledger-write";

const id = z.string();
const identified = z.strictObject({ id });
const account = z.strictObject({
  name: z.string(),
  kind: z.string().describe("Supported values: checking, savings, cash."),
  tagId: id.nullable().optional(),
  minimumBalanceCents: z.number().nullable().optional().describe("Positive whole cents. Omit to keep the saved minimum on edit; null clears it."),
});
const tag = z.strictObject({ name: z.string() });
const folder = z.strictObject({ name: z.string(), parentFolderId: id.nullable() });
const category = z.strictObject({ name: z.string(), folderId: id.nullable() });
const transaction = z.strictObject({
  accountId: id,
  otherAccountId: id.nullable().optional(),
  kind: z.string().describe("Supported values: expense, income, transfer, adjustment."),
  date: z.string(),
  payee: z.string(),
  amountCents: z.number(),
  cleared: z.boolean().optional(),
  notes: z.string().optional(),
  tagId: id.nullable().optional(),
  lines: z.array(z.strictObject({ envelopeId: id.nullable(), amountCents: z.number() })),
  source: z.string().optional(),
  sourceId: z.string().nullable().optional(),
});

const annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

function refusal(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

async function toolResult(action: () => Promise<object | null>): Promise<CallToolResult> {
  try {
    const result = await action();
    if (!result) return refusal("Record not found.");
    if ("error" in result && typeof result.error === "string") return refusal(result.error);
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  } catch {
    // Never disclose unexpected exceptions or their database parameters.
    return refusal("Unable to process budget operation.");
  }
}

async function rowToolResult(action: () => Promise<ReconcileResult>): Promise<CallToolResult> {
  return toolResult(async () => {
    const result = await action();
    return result && "ok" in result ? result : null;
  });
}

export function registerWriteTools(server: McpServer, userId: string, keyId: string) {
  const actor: LedgerActor = { kind: "mcp", id: keyId };
  server.registerTool("add_folder", {
    description: "Create a folder, using null for the top level. Returns its ID.",
    inputSchema: folder, annotations,
  }, (input) => toolResult(() => budget.addFolder(userId, input, actor)));
  server.registerTool("edit_folder", {
    description: "Rename or move a folder with its contents. Supply its name and parent (null for the top level).",
    inputSchema: folder.extend({ id }), annotations,
  }, ({ id, ...input }) => toolResult(() => budget.editFolder(userId, id, input, actor)));
  server.registerTool("delete_folder", {
    description: "Delete an empty folder.",
    inputSchema: identified, annotations,
  }, ({ id }) => toolResult(() => budget.deleteFolder(userId, id, actor)));
  server.registerTool("add_category", {
    description: "Create a category, using null for the top level. Returns its ID.",
    inputSchema: category, annotations,
  }, (input) => toolResult(() => budget.addEnvelope(userId, input, actor)));
  server.registerTool("edit_category", {
    description: "Rename or move a category. Supply its name and folder (null for the top level).",
    inputSchema: category.extend({ envelopeId: id }), annotations,
  }, ({ envelopeId, ...input }) => toolResult(() => budget.editEnvelope(userId, envelopeId, input, actor)));
  server.registerTool("delete_category", {
    description: "Delete an unused category.",
    inputSchema: z.strictObject({ envelopeId: id }), annotations,
  }, ({ envelopeId }) => toolResult(() => budget.deleteEnvelope(userId, envelopeId, actor)));
  server.registerTool("merge_category", {
    description: "Irreversibly merge a source category into a target, moving its mappings, notes and current card rows. The source cannot have transactions, fills or targets.",
    inputSchema: z.strictObject({ sourceEnvelopeId: id, targetEnvelopeId: id }), annotations,
  }, ({ sourceEnvelopeId, targetEnvelopeId }) => toolResult(() => budget.mergeEnvelope(userId, sourceEnvelopeId, targetEnvelopeId, actor)));
  server.registerTool("delete_fill", {
    description: "Delete a saved fill and return its amounts to Available.",
    inputSchema: identified, annotations,
  }, ({ id }) => toolResult(() => deleteFill(userId, actor, id)));
  server.registerTool("set_fills_per_month", {
    description: "Set the number of fills per month to a positive whole number.",
    inputSchema: z.strictObject({ fillsPerMonth: z.number() }), annotations,
  }, ({ fillsPerMonth }) => toolResult(() => setFillsPerMonth(userId, actor, fillsPerMonth)));
  server.registerTool("set_category_target", {
    description: "Set a category target effective from a calendar date (YYYY-MM-DD), replacing any target for the same date.",
    inputSchema: z.strictObject({
      envelopeId: id, effectiveDate: z.string(), amountCents: z.number(),
      cadence: z.string().describe("monthly, semi-monthly, every-three-months, quarterly, annual, or goal"),
      dueDate: z.string().nullable().optional(), startDate: z.string().nullable().optional(),
    }), annotations,
  }, (input) => toolResult(() => setCategoryTarget(userId, actor, input as TargetInput)));
  server.registerTool("remove_category_target", {
    description: "Remove exactly one dated category target.",
    inputSchema: z.strictObject({ envelopeId: id, effectiveDate: z.string() }), annotations,
  }, ({ envelopeId, effectiveDate }) => toolResult(() => removeCategoryTarget(userId, actor, envelopeId, effectiveDate)));
  server.registerTool("preview_import", {
    description: "Preview ordered bank-export transaction inputs. Returns a preview ID and a disposition and reason per row; no ledger entries are written.",
    inputSchema: z.strictObject({
      rows: z.array(z.unknown()).describe(
        "Transaction inputs in export order. Each row supplies accountId, kind, date (YYYY-MM-DD), payee, amountCents, source, and lines (envelopeId and amountCents). Optional: otherAccountId, sourceId, cleared, notes, tagId. Malformed rows receive individual refusals.",
      ),
    }),
    annotations: { ...annotations, destructiveHint: false },
  }, ({ rows }) => toolResult(() => ledger.previewImport(userId, rows)));
  server.registerTool("save_import", {
    description: "Save the added rows of a preview as one batch, if the owner ledger has not changed. Repeated saves add nothing.",
    inputSchema: z.strictObject({ previewId: id }),
    annotations: { ...annotations, idempotentHint: true },
  }, ({ previewId }) => toolResult(() => ledger.saveImportPreview(userId, previewId, actor)));
  server.registerTool("undo_batch", {
    description: "Undo an import batch subject to the ledger's undo safeguards.",
    inputSchema: z.strictObject({ batchId: id }), annotations,
  }, ({ batchId }) => toolResult(() => ledger.undoBatch(userId, batchId, actor)));
  server.registerTool("check_balance", {
    description: "Compare the account's cleared balance with the bank balance in whole cents. Difference is cleared balance minus bank balance.",
    inputSchema: z.strictObject({ accountId: id, bankBalanceCents: z.number() }),
    annotations: { ...annotations, readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  }, ({ accountId, bankBalanceCents }) => toolResult(async () => {
    if (!Number.isSafeInteger(bankBalanceCents)) return { error: "Enter a bank balance in whole cents." };
    const clearedBalanceCents = await ledger.getClearedAccountBalance(userId, accountId);
    if (clearedBalanceCents === null) return null;
    const difference = Number(BigInt(clearedBalanceCents) - BigInt(bankBalanceCents));
    if (!Number.isSafeInteger(difference)) return { error: "Calculated difference exceeds the supported whole-cent range." };
    return { accountId, clearedBalanceCents, bankBalanceCents, differenceCents: difference };
  }));
  server.registerTool("set_transaction_cleared", {
    description: "Set or unset the cleared status on one transaction without changing its other fields.",
    inputSchema: identified.extend({ cleared: z.boolean() }), annotations,
  }, ({ id, cleared }) => toolResult(() => ledger.setTransactionCleared(userId, id, cleared, actor)));
  server.registerTool("add_transaction", {
    description: "Add an expense, income, transfer, or adjustment in whole cents.",
    inputSchema: transaction.extend({ source: z.string() }), annotations,
  }, (input) => toolResult(() => ledger.addTransaction(userId, input as ledger.TransactionInput, actor)));
  server.registerTool("edit_transaction", {
    description: "Edit one transaction. Supply its transaction fields; the source identity cannot be changed.",
    inputSchema: transaction.extend({ id }), annotations,
  }, ({ id, ...input }) => toolResult(() => ledger.editTransaction(userId, id, input as ledger.TransactionEdit, actor)));
  server.registerTool("delete_transaction", {
    description: "Delete one transaction.",
    inputSchema: identified, annotations,
  }, ({ id }) => toolResult(() => ledger.deleteTransaction(userId, id, actor)));

  server.registerTool("add_account", {
    description: "Create a checking, savings, or cash account.",
    inputSchema: account, annotations,
  }, (input) => toolResult(() => ledger.addAccount(userId, input as ledger.AccountInput, actor)));
  server.registerTool("edit_account", {
    description: "Edit an account's settings.",
    inputSchema: account.extend({ id }), annotations,
  }, ({ id, ...input }) => toolResult(() => ledger.editAccount(userId, id, input as ledger.AccountInput, actor)));
  server.registerTool("delete_account", {
    description: "Delete an unused account.",
    inputSchema: identified, annotations,
  }, ({ id }) => toolResult(() => ledger.deleteAccount(userId, id, actor)));

  server.registerTool("add_tag", {
    description: "Create a tag.",
    inputSchema: tag, annotations,
  }, (input) => toolResult(() => ledger.addTag(userId, input, actor)));
  server.registerTool("edit_tag", {
    description: "Rename a tag.",
    inputSchema: tag.extend({ id }), annotations,
  }, ({ id, ...input }) => toolResult(() => ledger.editTag(userId, id, input, actor)));
  server.registerTool("delete_tag", {
    description: "Delete a tag and remove its ledger assignments.",
    inputSchema: identified, annotations,
  }, ({ id }) => toolResult(() => ledger.deleteTag(userId, id, actor)));
  server.registerTool("set_account_tag", {
    description: "Assign or clear an account's tag.",
    inputSchema: identified.extend({ tagId: id.nullable() }), annotations,
  }, ({ id, tagId }) => toolResult(() => ledger.setAccountTag(userId, id, tagId, actor)));
  server.registerTool("set_category_tag", {
    description: "Assign or remove a tag on a category.",
    inputSchema: z.strictObject({ envelopeId: id, tagId: id, assigned: z.boolean() }), annotations,
  }, ({ envelopeId, tagId, assigned }) => toolResult(() => ledger.setCategoryTag(userId, envelopeId, tagId, assigned, actor)));
  server.registerTool("upload_card_export", {
    description: "Upload a card export with expected converted row count, positive charges and negative credits in whole cents. Supply the current upload ID to replace it, or null for no current upload.",
    inputSchema: z.strictObject({
      cardId: id, csv: z.string(), balanceCents: z.number(), expectedRowCount: z.number(),
      expectedChargesCents: z.number(), expectedCreditsCents: z.number(), replacesUploadId: id.nullable(),
    }), annotations,
  }, ({ cardId, csv, balanceCents, ...expected }) => toolResult(() => uploadCardExport(userId, cardId, csv, balanceCents, expected)));
  server.registerTool("set_card_rows_open", {
    description: "Open or close every selected row in the card's current upload in one save.",
    inputSchema: z.strictObject({ cardId: id, rowIds: z.array(id), open: z.boolean() }), annotations,
  }, ({ cardId, rowIds, open }) => rowToolResult(() => setRowsOpen(userId, cardId, rowIds, open)));
  server.registerTool("set_card_rows_category", {
    description: "Assign a category to every selected open row in the card's current upload. Optionally remember the payees for future uploads.",
    inputSchema: z.strictObject({ cardId: id, rowIds: z.array(id), envelopeId: id, remember: z.boolean().optional() }), annotations,
  }, ({ cardId, rowIds, envelopeId, remember }) => rowToolResult(() => setRowsEnvelope(userId, cardId, rowIds, envelopeId, remember)));
  server.registerTool("set_card_defaults", {
    description: "Set or clear a card's default paying account and tag.",
    inputSchema: identified.extend({ accountId: id.nullable(), tagId: id.nullable() }), annotations,
  }, ({ id, ...input }) => toolResult(() => ledger.setCardDefaults(userId, id, input, actor)));
}
