import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, getTableColumns, sql } from "drizzle-orm";
import { card, envelope, folder, payeeMapping, run, runRow, transactionNote } from "../db/budget-schema";
import { ROWS_PER_BULK_BATCH, type BulkCategorySelection } from "../lib/bulk-category-selection";
import { budgetTree, compareNames, envelopePath, folderPath } from "../lib/budget-tree";
import { importAssignments, longestMappings, normalizeMatchText } from "../lib/category-matching";
import { amex } from "../lib/transformers/amex";
import { chase } from "../lib/transformers/chase";
import { parseCents, type TransformResult } from "../lib/transformers/shared";
import { getDatabase } from "./database";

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

export async function loadRun(userId: string, cardId: string, csv: string, balanceCents: number): Promise<LoadResult> {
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
      return { ok: true };
    });
  } catch {
    throw new Error("Unable to load this export.");
  }
}

function ownedRunRows<T extends { envelopeId: string | null; categorySource: string | null }>(rows: T[], categoryIds: Set<string>): T[] {
  return rows.map(row => row.envelopeId !== null && !categoryIds.has(row.envelopeId)
    ? { ...row, envelopeId: null, categorySource: null }
    : row);
}

export async function getCardsHome(userId: string) {
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    const cards = (await tx.select({ id: card.id, name: card.name, format: card.format }).from(card).where(eq(card.userId, userId))).sort(compareNames);
    const runs = await tx.select(getTableColumns(run)).from(run).innerJoin(card, eq(run.cardId, card.id)).where(eq(card.userId, userId));
    const rows = await tx.select(getTableColumns(runRow)).from(runRow).innerJoin(run, eq(runRow.runId, run.id)).innerJoin(card, eq(run.cardId, card.id)).where(eq(card.userId, userId));
    const categoryIds = new Set((await tx.select({ id: envelope.id }).from(envelope).where(eq(envelope.userId, userId))).map(item => item.id));
    return cards.map((selectedCard) => {
      const latest = runs.find((item) => item.cardId === selectedCard.id);
      if (!latest) return { ...selectedCard, run: null };
      const openRows = rows.filter((row) => row.runId === latest.id && row.open);
      return { ...selectedCard, run: { ...latest, ...runState(latest, ownedRunRows(openRows, categoryIds)) } };
    });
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
  if (typeof cardId !== "string" || typeof rowId !== "string" || typeof open !== "boolean") return { error: { kind: "not_found" } };
  try {
    return await getDatabase().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(169883, 2)`);
      const [latest] = await tx.select(getTableColumns(run)).from(run).innerJoin(card, eq(run.cardId, card.id)).where(and(eq(run.cardId, cardId), eq(card.userId, userId)));
      if (!latest) return { error: { kind: "not_found" } };
      const changed = await tx.update(runRow).set({ open }).where(and(eq(runRow.id, rowId), eq(runRow.runId, latest.id))).returning({ id: runRow.id });
      if (!changed.length) return { error: { kind: "not_found" } };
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
async function getCategoryRun(userId: string, cardId: string, picker = false) {
  if (typeof cardId !== "string") return { kind: "not_found" } as const;
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    const [selectedCard] = await tx.select({ id: card.id, name: card.name, format: card.format }).from(card).where(and(eq(card.id, cardId), eq(card.userId, userId)));
    if (!selectedCard) return { kind: "not_found" } as const;
    const [latest] = await tx.select(getTableColumns(run)).from(run).innerJoin(card, eq(run.cardId, card.id)).where(and(eq(run.cardId, cardId), eq(card.userId, userId)));
    if (!latest) return { kind: "no_run", card: selectedCard } as const;
    const rows = await tx.select().from(runRow).where(and(eq(runRow.runId, latest.id), eq(runRow.open, true))).orderBy(desc(runRow.date), asc(runRow.position));
    const folders = await tx.select().from(folder).where(eq(folder.userId, userId));
    const envelopes = await tx.select().from(envelope).where(eq(envelope.userId, userId));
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
  });
}

export async function getCategorize(userId: string, cardId: string) {
  return getCategoryRun(userId, cardId, true);
}

export async function getSplit(userId: string, cardId: string) {
  const snapshot = await getCategoryRun(userId, cardId);
  if (snapshot?.kind !== "run") return snapshot;
  const totals = new Map<string, number>();
  for (const row of snapshot.rows) {
    if (row.envelopeId !== null) totals.set(row.envelopeId, (totals.get(row.envelopeId) ?? 0) + row.amountCents);
  }
  const categories = snapshot.categories.map((category) => ({ ...category, amountCents: totals.get(category.id) ?? 0 })).filter((category) => category.amountCents !== 0);
  return { ...snapshot, categories, totalCents: categories.reduce((total, category) => total + category.amountCents, 0) };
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
