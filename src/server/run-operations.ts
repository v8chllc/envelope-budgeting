"use server";

import "server-only";
import type { BulkCategorySelection } from "../lib/bulk-category-selection";
import { parseCents } from "../lib/transformers/shared";
import { fileTooLarge } from "../lib/upload-limit";
import * as operations from "./run-operations-db";
import type { LoadResult, ReconcileResult, PaymentSelection, RecordPaymentResult } from "./run-operations-db";
import { getSettingsSession } from "./session";

export type { LoadError, LoadResult, RunStep, CategoryOption, ReconcileResult } from "./run-operations-db";

export async function loadRun(cardId: string, formData: FormData): Promise<LoadResult> {
  const session = await getSettingsSession();
  if (!session) return null;
  if (typeof cardId !== "string" || !(formData instanceof FormData)) return null;
  const balance = formData.get("balance");
  const balanceCents = typeof balance === "string" ? parseCents(balance) : null;
  if (balanceCents === null) return { error: { kind: "balance_error" } };
  const file = formData.get("file");
  if (!(file instanceof File)) return { error: { kind: "columns_mismatch" } };
  if (fileTooLarge(file.size)) throw new Error("Unable to load this export.");
  // Neither file names nor unneeded CSV columns enter the persistence boundary.
  const csv = await file.text();
  return operations.loadRun(session.user.id, cardId, csv, balanceCents);
}

export async function getCardsHome() {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.getCardsHome(session.user.id);
}

export async function resetRun(cardId: string, expectedRunId: string): Promise<{ ok: true } | { error: { kind: "not_found" | "conflict" } } | null> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.resetRun(session.user.id, cardId, expectedRunId);
}

export async function getReconcile(cardId: string) {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.getReconcile(session.user.id, cardId);
}

export async function setRowOpen(cardId: string, rowId: string, open: boolean): Promise<ReconcileResult> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.setRowOpen(session.user.id, cardId, rowId, open);
}

export async function updateRunBalance(cardId: string, value: string, expectedRunId: string): Promise<ReconcileResult> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.updateRunBalance(session.user.id, cardId, value, expectedRunId);
}

export async function getCategorize(cardId: string) {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.getCategorize(session.user.id, cardId);
}

export async function getSplit(cardId: string) {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.getSplit(session.user.id, cardId);
}

export async function setRowEnvelope(cardId: string, rowId: string, envelopeId: string, remember = false): Promise<ReconcileResult> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.setRowEnvelope(session.user.id, cardId, rowId, envelopeId, remember);
}

export async function setRowsEnvelope(cardId: string, selection: string[] | BulkCategorySelection, envelopeId: string, remember = false): Promise<ReconcileResult> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.setRowsEnvelope(session.user.id, cardId, selection, envelopeId, remember);
}

export async function markRunDone(cardId: string, expectedRunId: string): Promise<ReconcileResult> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.markRunDone(session.user.id, cardId, expectedRunId);
}

export async function recordPayment(cardId: string, expectedRunId: string, selection: PaymentSelection): Promise<RecordPaymentResult> {
  const session = await getSettingsSession();
  if (!session) return null;
  return operations.recordPayment(session.user.id, cardId, expectedRunId, selection);
}
