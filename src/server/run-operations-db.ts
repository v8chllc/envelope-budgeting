import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, getTableColumns, sql } from "drizzle-orm";
import { budgetAccount, card, changeLog, envelope, ledgerTransaction, payeeMapping, run, runRow, tag, transactionLine, transactionNote } from "../db/budget-schema";
import { ROWS_PER_BULK_BATCH, type BulkCategorySelection } from "../lib/bulk-category-selection";
import { budgetTree, compareNames, envelopePath, folderPath } from "../lib/budget-tree";
import { importAssignments, longestMappings, normalizeMatchText } from "../lib/category-matching";
import { amex } from "../lib/transformers/amex";
import { chase } from "../lib/transformers/chase";
import { fileTooLarge, MAX_EXPORT_BYTES } from "../lib/upload-limit";
import { parseCents, type TransactionRow, type TransformResult } from "../lib/transformers/shared";
import { getDatabase } from "./database";
import { readOwnedBudgetTree } from "./budget-operations-db";
import { addTransactionInWrite } from "./ledger-operations-db";
import { writeLedger } from "./ledger-write";

export type LoadError = Exclude<TransformResult, { kind: "rows" }> | { kind: "balance_error" } | { kind: "missing_card" };
export type LoadResult = { ok: true } | { error: LoadError } | null;
export type RunStep = "Reconcile" | "Categorize" | "Split ready" | "Done";
export type CategoryOption = { id: string; path: string; folderId: string | null; group: string | null };

function runState(latest: { balanceCents: number; doneAt: Date | null }, rows: { amountCents: number; envelopeId: string | null }[]) {
  const openTotalCents = rows.reduce((total, row) => total + row.amountCents, 0);
  const differenceCents = latest.balanceCents - openTotalCents;
  const step: RunStep = differenceCents !== 0 ? "Reconcile"
    : rows.some((row) => row.envelopeId === null) ? "Categorize"
    : latest.doneAt ? "Done" : "Split ready";
  return { openTotalCents, differenceCents, step };
}

type UploadExpectations = {
  expectedRowCount: number;
  expectedChargesCents: number;
  expectedCreditsCents: number;
  replacesUploadId: string | null;
};
type SavedUpload = { uploadId: string; rowCount: number };
type UploadResult = SavedUpload | { error: LoadError | string } | null;

function checkUploadTotals(rows: TransactionRow[], expected: UploadExpectations): string | null {
  let charges = BigInt(0), credits = BigInt(0);
  for (const row of rows) {
    if (row.amountCents > 0) charges += BigInt(row.amountCents);
    else credits += BigInt(row.amountCents);
  }
  if (rows.length === expected.expectedRowCount &&
      Number.isSafeInteger(expected.expectedChargesCents) && BigInt(expected.expectedChargesCents) === charges &&
      Number.isSafeInteger(expected.expectedCreditsCents) && BigInt(expected.expectedCreditsCents) === credits) return null;
  return `Export totals do not match. Expected row count: ${expected.expectedRowCount}, charges cents: ${expected.expectedChargesCents}, credits cents: ${expected.expectedCreditsCents}. Actual row count: ${rows.length}, charges cents: ${charges}, credits cents: ${credits}.`;
}

async function saveUpload(userId: string, cardId: string, csv: string, balanceCents: number, expected?: UploadExpectations): Promise<UploadResult> {
  if (typeof cardId !== "string") return null;
  if (!Number.isSafeInteger(balanceCents)) return { error: { kind: "balance_error" } };
  if (typeof csv !== "string") return { error: { kind: "columns_mismatch" } };
  try {
    return await getDatabase().transaction(async (tx) => {
      // Share the Settings lock so format changes, card deletion and replacement
      // observe one another's committed state before resolving the card.
      await tx.execute(sql`select pg_advisory_xact_lock(169883, 2)`);
      const [selectedCard] = await tx.select({ id: card.id, name: card.name, format: card.format }).from(card).where(and(eq(card.id, cardId), eq(card.userId, userId)));
      if (!selectedCard) return { error: { kind: "missing_card" } };
      const converted = selectedCard.format === "amex" ? amex(csv) : chase(csv);
      if (converted.kind !== "rows") return { error: converted };
      if (expected) {
        const [latest] = await tx.select({ id: run.id }).from(run).where(eq(run.cardId, cardId));
        if ((latest?.id ?? null) !== expected.replacesUploadId) return { error: "Current upload does not match replacesUploadId." };
        const mismatch = checkUploadTotals(converted.rows, expected);
        if (mismatch) return { error: mismatch };
      }
      const mappings = await tx.select(getTableColumns(payeeMapping)).from(payeeMapping)
        .innerJoin(envelope, eq(payeeMapping.envelopeId, envelope.id))
        .where(and(eq(payeeMapping.userId, userId), eq(envelope.userId, userId)));
      const notes = await tx.select(getTableColumns(transactionNote)).from(transactionNote)
        .innerJoin(envelope, eq(transactionNote.envelopeId, envelope.id))
        .where(and(eq(transactionNote.userId, userId), eq(envelope.userId, userId)));
      const assignments = importAssignments(converted.rows, mappings, notes);
      await tx.delete(run).where(eq(run.cardId, cardId));
      const runId = randomUUID();
      await tx.insert(run).values({ id: runId, cardId, balanceCents });
      for (const row of converted.rows) {
        await tx.insert(runRow).values({ id: randomUUID(), runId, ...row, ...assignments.get(row.position), open: false });
      }
      return { uploadId: runId, rowCount: converted.rows.length };
    });
  } catch {
    throw new Error("Unable to load this export.");
  }
}

export async function loadRun(userId: string, cardId: string, csv: string, balanceCents: number): Promise<LoadResult> {
  const result = await saveUpload(userId, cardId, csv, balanceCents);
  if (!result) return null;
  if ("uploadId" in result) return { ok: true };
  if (typeof result.error === "string") throw new Error("Unable to load this export.");
  return { error: result.error };
}

export async function uploadCardExport(userId: string, cardId: string, csv: string, balanceCents: number, expected: UploadExpectations): Promise<SavedUpload | { error: string } | null> {
  if (fileTooLarge(Buffer.byteLength(csv, "utf8"))) return { error: `Export exceeds ${MAX_EXPORT_BYTES} UTF-8 bytes.` };
  const result = await saveUpload(userId, cardId, csv, balanceCents, expected);
  if (!result || "uploadId" in result) return result;
  if (typeof result.error === "string") return { error: result.error };
  switch (result.error.kind) {
    case "missing_card": return null;
    case "balance_error": return { error: "Balance must be a safe whole number of cents." };
    case "columns_mismatch": return { error: "Export columns do not match the card format." };
    case "no_rows": return { error: "Export contains no rows." };
    case "bad_row": return { error: `Export row ${result.error.row} cannot be read.` };
  }
}

function ownedRunRows<T extends { envelopeId: string | null; categorySource: string | null }>(rows: T[], categoryIds: Set<string>): T[] {
  return rows.map(row => row.envelopeId !== null && !categoryIds.has(row.envelopeId)
    ? { ...row, envelopeId: null, categorySource: null }
    : row);
}

async function readCardRuns(tx: Transaction, userId: string, cardId?: string) {
  const owned = and(eq(card.userId, userId), cardId === undefined ? undefined : eq(card.id, cardId));
  const cards = (await tx.select({
    id: card.id, name: card.name, format: card.format,
    defaultAccountId: budgetAccount.id, defaultTagId: tag.id,
  }).from(card)
    .leftJoin(budgetAccount, and(eq(card.defaultAccountId, budgetAccount.id), eq(budgetAccount.userId, userId)))
    .leftJoin(tag, and(eq(card.defaultTagId, tag.id), eq(tag.userId, userId)))
    .where(owned)).sort(compareNames);
  const runs = await tx.select(getTableColumns(run)).from(run).innerJoin(card, eq(run.cardId, card.id)).where(owned);
  const rows = await tx.select(getTableColumns(runRow)).from(runRow).innerJoin(run, eq(runRow.runId, run.id))
    .innerJoin(card, eq(run.cardId, card.id)).where(owned).orderBy(desc(runRow.date), asc(runRow.position));
  const categoryIds = new Set((await tx.select({ id: envelope.id }).from(envelope).where(eq(envelope.userId, userId))).map(item => item.id));
  return cards.map((selectedCard) => {
    const latest = runs.find((item) => item.cardId === selectedCard.id);
    if (!latest) return { card: selectedCard, run: null, rows: [] };
    const ownedRows = ownedRunRows(rows.filter(row => row.runId === latest.id), categoryIds);
    return { card: selectedCard, run: { ...latest, ...runState(latest, ownedRows.filter(row => row.open)) }, rows: ownedRows };
  });
}

export async function getCardsHome(userId: string) {
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    return (await readCardRuns(tx, userId)).map(({ card, run }) => ({ id: card.id, name: card.name, format: card.format, run }));
  });
}

function cardUpload(latest: NonNullable<Awaited<ReturnType<typeof readCardRuns>>[number]["run"]> | null) {
  if (!latest) return null;
  const { id, uploadedAt, balanceCents, openTotalCents, differenceCents, step, recordedPaymentId } = latest;
  return { id, uploadedAt, balanceCents, openTotalCents, differenceCents, step, paymentRecorded: recordedPaymentId !== null };
}

export async function getCardsForMcp(userId: string) {
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    return (await readCardRuns(tx, userId)).map(({ card, run }) => ({ ...card, upload: cardUpload(run) }));
  });
}

export async function getCardUpload(userId: string, cardId: string) {
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    const [snapshot] = await readCardRuns(tx, userId, cardId);
    if (!snapshot) return null;
    const { card, run, rows } = snapshot;
    const totals = splitTotals(rows.filter(row => row.open));
    const { folders, envelopes } = await readOwnedBudgetTree(tx, userId);
    const categoryTotals = budgetTree(folders, envelopes).filter(item => item.kind === "envelope")
      .map(item => ({ envelopeId: item.id, amountCents: totals.get(item.id) ?? 0 })).filter(item => item.amountCents !== 0);
    return {
      ...card, upload: cardUpload(run),
      rows: rows.map(({ id, date, description, amountCents, open, envelopeId, categorySource }) =>
        ({ id, date, description, amountCents, open, envelopeId, categorySource })),
      categoryTotals,
    };
  });
}

export async function resetRun(userId: string, cardId: string, expectedRunId: string): Promise<{ ok: true } | { error: { kind: "not_found" | "conflict" } } | null> {
  if (typeof cardId !== "string") return { error: { kind: "not_found" } };
  try {
    return await getDatabase().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(169883, 2)`);
      const [latest] = await tx.select({ id: run.id }).from(run).innerJoin(card, eq(run.cardId, card.id)).where(and(eq(run.cardId, cardId), eq(card.userId, userId)));
      if (!latest) return { error: { kind: "not_found" } };
      if (typeof expectedRunId !== "string" || latest.id !== expectedRunId) return { error: { kind: "conflict" } };
      // Deleting the current run cascades to its rows, leaving saved rules intact.
      await tx.delete(run).where(eq(run.id, latest.id));
      return { ok: true };
    });
  } catch {
    throw new Error("Unable to reset this upload.");
  }
}

export type ReconcileResult = { ok: true } | { error: { kind: "not_found" | "balance_error" | "conflict" } } | null;

/** Read the card, its current run and every row from one snapshot. */
export async function getReconcile(userId: string, cardId: string) {
  if (typeof cardId !== "string") return { kind: "not_found" } as const;
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    const [selectedCard] = await tx.select({ id: card.id, name: card.name, format: card.format }).from(card).where(and(eq(card.id, cardId), eq(card.userId, userId)));
    if (!selectedCard) return { kind: "not_found" } as const;
    const [latest] = await tx.select(getTableColumns(run)).from(run).innerJoin(card, eq(run.cardId, card.id)).where(and(eq(run.cardId, cardId), eq(card.userId, userId)));
    if (!latest) return { kind: "no_run", card: selectedCard } as const;
    const rows = await tx.select().from(runRow).where(eq(runRow.runId, latest.id)).orderBy(desc(runRow.date), asc(runRow.position));
    return { kind: "run", card: selectedCard, run: latest, rows } as const;
  });
}

export async function setRowOpen(userId: string, cardId: string, rowId: string, open: boolean): Promise<ReconcileResult> {
  return setRowsOpen(userId, cardId, [rowId], open);
}

export async function setRowsOpen(userId: string, cardId: string, rowIds: string[], open: boolean): Promise<ReconcileResult> {
  const notFound = { error: { kind: "not_found" } } as const;
  if (typeof cardId !== "string" || !Array.isArray(rowIds) || typeof open !== "boolean") return notFound;
  const ids = [...new Set(rowIds)];
  if (!ids.length || ids.some(id => typeof id !== "string")) return notFound;
  try {
    return await getDatabase().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(169883, 2)`);
      const [latest] = await tx.select({ id: run.id }).from(run).innerJoin(card, eq(run.cardId, card.id)).where(and(eq(run.cardId, cardId), eq(card.userId, userId)));
      if (!latest) return notFound;
      const selected = and(eq(runRow.runId, latest.id), sql`${runRow.id} = any(${sql.param(ids)}::text[])`);
      const matches = await tx.select({ id: runRow.id }).from(runRow).where(selected);
      if (matches.length !== ids.length) return notFound;
      await tx.update(runRow).set({ open }).where(selected);
      await tx.update(run).set({ doneAt: null }).where(eq(run.id, latest.id));
      return { ok: true };
    });
  } catch {
    throw new Error("Unable to save this row.");
  }
}

export async function updateRunBalance(userId: string, cardId: string, value: string, expectedRunId: string): Promise<ReconcileResult> {
  const balanceCents = typeof value === "string" ? parseCents(value) : null;
  if (balanceCents === null) return { error: { kind: "balance_error" } };
  if (typeof cardId !== "string") return { error: { kind: "not_found" } };
  try {
    return await getDatabase().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(169883, 2)`);
      const [latest] = await tx.select(getTableColumns(run)).from(run).innerJoin(card, eq(run.cardId, card.id)).where(and(eq(run.cardId, cardId), eq(card.userId, userId)));
      if (!latest) return { error: { kind: "not_found" } };
      // The rendered identity is a precondition, never a resource selector.
      if (typeof expectedRunId !== "string" || latest.id !== expectedRunId) return { error: { kind: "conflict" } };
      await tx.update(run).set({ balanceCents, doneAt: null }).where(eq(run.id, latest.id));
      return { ok: true };
    });
  } catch {
    throw new Error("Unable to save the card balance.");
  }
}

/** Category data and open rows share a snapshot with the current run. */
async function readCategoryRun(tx: Transaction, userId: string, cardId: string, picker = false) {
  if (typeof cardId !== "string") return { kind: "not_found" } as const;
  const [selectedCard] = await tx.select({ id: card.id, name: card.name, format: card.format }).from(card).where(and(eq(card.id, cardId), eq(card.userId, userId)));
  if (!selectedCard) return { kind: "not_found" } as const;
  const [latest] = await tx.select(getTableColumns(run)).from(run).innerJoin(card, eq(run.cardId, card.id)).where(and(eq(run.cardId, cardId), eq(card.userId, userId)));
  if (!latest) return { kind: "no_run", card: selectedCard } as const;
  const rows = await tx.select().from(runRow).where(and(eq(runRow.runId, latest.id), eq(runRow.open, true))).orderBy(desc(runRow.date), asc(runRow.position));
  const { folders, envelopes } = await readOwnedBudgetTree(tx, userId);
  const byId = new Map(envelopes.map((item) => [item.id, item]));
  const categories: CategoryOption[] = budgetTree(folders, envelopes).filter((item) => item.kind === "envelope").map((item) => {
    const category = byId.get(item.id)!;
    return { id: category.id, path: envelopePath(category, folders), folderId: category.folderId, group: category.folderId === null ? null : folderPath(category.folderId, folders).join(" › ") };
  });
  if (picker) {
    const folderOrder = new Map(budgetTree(folders, []).map((item, index) => [item.id, index]));
    const order = (id: string) => {
      const folderId = byId.get(id)!.folderId;
      return folderId === null ? -1 : folderOrder.get(folderId)!;
    };
    categories.sort((a, b) => order(a.id) - order(b.id));
  }
  const ownedRows = ownedRunRows(rows, new Set(byId.keys()));
  return { kind: "run", card: selectedCard, run: { ...latest, ...runState(latest, ownedRows) }, rows: ownedRows, categories } as const;
}

export async function getCategorize(userId: string, cardId: string) {
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    return readCategoryRun(tx, userId, cardId, true);
  });
}

function splitTotals(rows: { envelopeId: string | null; amountCents: number }[]) {
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (row.envelopeId !== null) totals.set(row.envelopeId, (totals.get(row.envelopeId) ?? 0) + row.amountCents);
  }
  return totals;
}

export async function getSplit(userId: string, cardId: string) {
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    const snapshot = await readCategoryRun(tx, userId, cardId);
    if (snapshot.kind !== "run") return snapshot;
    const totals = splitTotals(snapshot.rows);
    const categories = snapshot.categories.map((category) => ({ ...category, amountCents: totals.get(category.id) ?? 0 })).filter((category) => category.amountCents !== 0);
    const [defaults] = await tx.select({ accountId: card.defaultAccountId, tagId: card.defaultTagId }).from(card).where(and(eq(card.id, cardId), eq(card.userId, userId)));
    const accounts = (await tx.select({ id: budgetAccount.id, name: budgetAccount.name, kind: budgetAccount.kind }).from(budgetAccount).where(eq(budgetAccount.userId, userId))).sort(compareNames);
    const eligibleAccounts = accounts.filter(account => account.kind === "checking" || account.kind === "savings");
    const tags = (await tx.select({ id: tag.id, name: tag.name }).from(tag).where(eq(tag.userId, userId))).sort(compareNames);
    const paymentOptions = {
      accounts: eligibleAccounts, tags,
      defaultAccountId: eligibleAccounts.find(account => account.id === defaults.accountId)?.id ?? null,
      defaultTagId: tags.find(item => item.id === defaults.tagId)?.id ?? null,
    };
    let payment: { amountCents: number; accountName: string; date: string; lineCount: number; tagName: string | null; recordedAt: Date } | null = null;
    if (snapshot.run.recordedPaymentId !== null) {
      const [linked] = await tx.select().from(ledgerTransaction).where(and(eq(ledgerTransaction.id, snapshot.run.recordedPaymentId), eq(ledgerTransaction.userId, userId)));
      if (linked) {
        const lines = await tx.select({ position: transactionLine.position }).from(transactionLine).where(eq(transactionLine.transactionId, linked.id));
        const changes = await tx.select({ at: changeLog.at, before: changeLog.before }).from(changeLog)
          .where(and(eq(changeLog.userId, userId), eq(changeLog.entity, "transaction"), eq(changeLog.entityId, linked.id))).orderBy(changeLog.at, changeLog.id);
        const created = changes.find(change => change.before === null);
        if (!created) throw new Error("Missing payment creation record.");
        payment = {
          amountCents: linked.amountCents, accountName: accounts.find(account => account.id === linked.accountId)?.name ?? "Unknown account",
          date: linked.date, lineCount: lines.length, tagName: tags.find(item => item.id === linked.tagId)?.name ?? null,
          recordedAt: created.at,
        };
      }
    }
    return { ...snapshot, categories, totalCents: categories.reduce((total, category) => total + category.amountCents, 0), paymentOptions, payment };
  });
}

type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>["transaction"]>[0]>[0];

async function rememberPayees(userId: string, tx: Transaction, rows: { description: string; position: number }[], envelopeId: string) {
  const mappings = await tx.select().from(payeeMapping).where(eq(payeeMapping.userId, userId));
  const seen = new Set<string>();
  const updated = new Set<string>();
  // Match against the state at the start of the save, in file order.
  for (const row of rows.sort((a, b) => a.position - b.position)) {
    const normalized = normalizeMatchText(row.description);
    if (normalized === "" || seen.has(normalized)) continue;
    seen.add(normalized);
    const matches = longestMappings(row.description, mappings);
    if (matches.length === 1) {
      const id = matches[0].id;
      if (!updated.has(id)) {
        await tx.update(payeeMapping).set({ envelopeId }).where(and(eq(payeeMapping.id, id), eq(payeeMapping.userId, userId)));
        updated.add(id);
      }
    } else {
      await tx.insert(payeeMapping).values({ id: randomUUID(), userId, text: row.description, envelopeId });
    }
  }
}

export async function setRowEnvelope(userId: string, cardId: string, rowId: string, envelopeId: string, remember = false): Promise<ReconcileResult> {
  if (typeof cardId !== "string" || typeof rowId !== "string" || typeof envelopeId !== "string" || typeof remember !== "boolean") return { error: { kind: "not_found" } };
  try {
    return await getDatabase().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(169883, 2)`);
      const [latest] = await tx.select(getTableColumns(run)).from(run).innerJoin(card, eq(run.cardId, card.id)).where(and(eq(run.cardId, cardId), eq(card.userId, userId)));
      if (!latest) return { error: { kind: "not_found" } };
      const [category] = await tx.select({ id: envelope.id }).from(envelope).where(and(eq(envelope.id, envelopeId), eq(envelope.userId, userId)));
      if (!category) return { error: { kind: "not_found" } };
      const changed = await tx.update(runRow).set({ envelopeId, categorySource: null }).where(and(eq(runRow.id, rowId), eq(runRow.runId, latest.id), eq(runRow.open, true))).returning({ description: runRow.description, position: runRow.position });
      if (!changed.length) return { error: { kind: "not_found" } };
      if (remember) await rememberPayees(userId, tx, changed, envelopeId);
      await tx.update(run).set({ doneAt: null }).where(eq(run.id, latest.id));
      return { ok: true };
    });
  } catch {
    throw new Error("Unable to save this category.");
  }
}

export async function setRowsEnvelope(userId: string, cardId: string, selection: string[] | BulkCategorySelection, envelopeId: string, remember = false): Promise<ReconcileResult> {
  const notFound = { error: { kind: "not_found" } } as const;
  if (typeof cardId !== "string" || typeof envelopeId !== "string" || typeof remember !== "boolean") return notFound;
  let rowIds: string[];
  if (Array.isArray(selection)) rowIds = selection;
  else {
    const batches = selection?.batches;
    if (!Array.isArray(batches) || batches.some((batch) => !Array.isArray(batch?.rowIds) || batch.rowIds.length > ROWS_PER_BULK_BATCH)) return notFound;
    rowIds = batches.flatMap((batch) => batch.rowIds);
  }
  const ids = [...new Set(rowIds)];
  if (!ids.length || ids.some((id) => typeof id !== "string")) return notFound;

  try {
    return await getDatabase().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(169883, 2)`);
      const [latest] = await tx.select({ id: run.id }).from(run).innerJoin(card, eq(run.cardId, card.id)).where(and(eq(run.cardId, cardId), eq(card.userId, userId)));
      if (!latest) return notFound;
      const [category] = await tx.select({ id: envelope.id }).from(envelope).where(and(eq(envelope.id, envelopeId), eq(envelope.userId, userId)));
      if (!category) return notFound;

      // Bind the selection as one array parameter, even for a full run.
      const selected = and(
        eq(runRow.runId, latest.id),
        eq(runRow.open, true),
        sql`${runRow.id} = any(${sql.param(ids)}::text[])`,
      );
      const matches = await tx.select({ description: runRow.description, position: runRow.position }).from(runRow).where(selected);
      if (matches.length !== ids.length) return notFound;

      await tx.update(runRow).set({ envelopeId, categorySource: null }).where(selected);
      if (remember) await rememberPayees(userId, tx, matches, envelopeId);
      await tx.update(run).set({ doneAt: null }).where(eq(run.id, latest.id));
      return { ok: true };
    });
  } catch {
    throw new Error("Unable to save this category.");
  }
}

export async function markRunDone(userId: string, cardId: string, expectedRunId: string): Promise<ReconcileResult> {
  if (typeof cardId !== "string") return { error: { kind: "not_found" } };
  try {
    return await getDatabase().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(169883, 2)`);
      const [latest] = await tx.select(getTableColumns(run)).from(run).innerJoin(card, eq(run.cardId, card.id)).where(and(eq(run.cardId, cardId), eq(card.userId, userId)));
      if (!latest) return { error: { kind: "not_found" } };
      if (typeof expectedRunId !== "string" || latest.id !== expectedRunId) return { error: { kind: "conflict" } };
      const rows = await tx.select().from(runRow).where(and(eq(runRow.runId, latest.id), eq(runRow.open, true)));
      const categoryIds = new Set((await tx.select({ id: envelope.id }).from(envelope).where(eq(envelope.userId, userId))).map(item => item.id));
      if (runState(latest, ownedRunRows(rows, categoryIds)).step !== "Split ready") return { error: { kind: "conflict" } };
      await tx.update(run).set({ doneAt: new Date() }).where(eq(run.id, latest.id));
      return { ok: true };
    });
  } catch {
    throw new Error("Unable to mark this split entered.");
  }
}

export type PaymentSelection = { accountId: string; date: string; tagId: string | null };
export type RecordPaymentResult = { ok: true; id: string } | { error: string } | null;

export async function recordPayment(userId: string, cardId: string, expectedRunId: string, selection: PaymentSelection): Promise<RecordPaymentResult> {
  if (typeof cardId !== "string" || typeof expectedRunId !== "string" ||
      typeof selection?.accountId !== "string" || (selection.tagId !== null && typeof selection.tagId !== "string")) return null;
  try {
    return await writeLedger(async (tx) => {
      const [selectedCard] = await tx.select().from(card).where(and(eq(card.id, cardId), eq(card.userId, userId)));
      if (!selectedCard) return null;
      const [latest] = await tx.select().from(run).where(eq(run.cardId, cardId));
      if (!latest || latest.id !== expectedRunId) return { error: "This upload has changed. Reload Split and try again." };
      if (latest.recordedPaymentId !== null) return { error: "This split already has a recorded payment." };
      const rows = await tx.select().from(runRow).where(and(eq(runRow.runId, latest.id), eq(runRow.open, true)));
      const categoryIds = new Set((await tx.select({ id: envelope.id }).from(envelope).where(eq(envelope.userId, userId))).map(item => item.id));
      const ownedRows = ownedRunRows(rows, categoryIds);
      const state = runState(latest, ownedRows);
      if (state.step !== "Split ready" && state.step !== "Done") return { error: "Finish reconciling and categorizing this split first." };
      const lines = [...splitTotals(ownedRows)].filter(([, amount]) => amount !== 0)
        .map(([envelopeId, amount]) => ({ envelopeId, amountCents: -amount }));
      const amountCents = lines.reduce((total, line) => total + line.amountCents, 0);
      if (amountCents >= 0) return { error: "A payment requires a positive split total." };
      const [account] = await tx.select().from(budgetAccount).where(and(eq(budgetAccount.id, selection.accountId), eq(budgetAccount.userId, userId)));
      if (!account || (account.kind !== "checking" && account.kind !== "savings")) return { error: "Choose a checking or savings account." };
      const created = await addTransactionInWrite(tx, userId, {
        accountId: account.id, date: selection.date, tagId: selection.tagId, kind: "expense",
        amountCents, lines, cleared: false, source: "card_payment", payee: selectedCard.name + " payment",
      });
      if (!created || "error" in created) return created;
      const [linked] = await tx.update(run).set({ recordedPaymentId: created.id }).where(eq(run.id, latest.id)).returning({ id: run.id });
      if (!linked) throw new Error("Unable to link the payment.");
      return created;
    });
  } catch {
    throw new Error("Unable to record this payment.");
  }
}
