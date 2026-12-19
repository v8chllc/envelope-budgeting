"use server";

import "server-only";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { card, envelope, folder, payeeMapping, transactionNote } from "../db/budget-schema";
import { normalizeName } from "../lib/budget-name";
import { compareNames, isFolderWithin } from "../lib/budget-tree";
import { getDatabase } from "./database";
import { getSettingsSession } from "./session";

type Result = { ok: true } | { error: string } | null;
type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>["transaction"]>[0]>[0];
type FolderInput = { name: string; parentFolderId: string | null };
type EnvelopeInput = { name: string; folderId: string | null };
type CardInput = { name: string; format: "amex" | "chase" };
const duplicate = {
  folder: "A folder with that name is already in this folder.",
  envelope: "A category with that name is already in this folder.",
  card: "A card with that name already exists.",
};
const notEmpty = "This folder isn't empty. Move or delete what's in it first.";

function databaseCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return;
  if ("code" in error && typeof error.code === "string") return error.code;
  if ("cause" in error) return databaseCode(error.cause);
}
function validParent(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}
async function parentExists(tx: Transaction, id: string | null): Promise<boolean> {
  return id === null || (await tx.select({ id: folder.id }).from(folder).where(eq(folder.id, id))).length > 0;
}
async function mutate(kind: keyof typeof duplicate, action: (tx: Transaction) => Promise<Result>): Promise<Result> {
  if (!await getSettingsSession()) return null;
  try {
    return await getDatabase().transaction(async (tx) => {
      // All settings writers take this transaction-scoped lock before reading
      // ancestry. Waiting writers read the preceding commit, preventing cycles
      // from concurrent moves. No session-level lock survives the transaction.
      await tx.execute(sql`select pg_advisory_xact_lock(169883, 2)`);
      return action(tx);
    });
  } catch (error) {
    const code = databaseCode(error);
    if (code === "23505") return { error: duplicate[kind] };
    if (code === "23503" && kind === "folder") return { error: notEmpty };
    if (code === "23503" && kind === "envelope") return { error: "This category is used in a card's latest run and can't be deleted." };
    throw new Error("Unable to update settings.");
  }
}

export async function getBudgetTree() {
  if (!await getSettingsSession()) return null;
  return getDatabase().transaction(async (tx) => {
    // One snapshot keeps envelopes and their folder ancestry consistent.
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    return { folders: await tx.select().from(folder), envelopes: await tx.select().from(envelope) };
  });
}
export async function getCards() {
  if (!await getSettingsSession()) return null;
  return (await getDatabase().select().from(card)).sort(compareNames);
}

async function writeFolder(input: FolderInput, mode: "add" | "edit", id?: string): Promise<Result> {
  return mutate("folder", async (tx) => {
    const normalized = normalizeName(input?.name);
    if ("error" in normalized) return normalized;
    if (!validParent(input?.parentFolderId) || !await parentExists(tx, input.parentFolderId)) return null;
    if (mode === "edit") {
      if (typeof id !== "string") return null;
      const folders = await tx.select().from(folder);
      if (!folders.some((row) => row.id === id)) return null;
      if (isFolderWithin(input.parentFolderId, id, folders)) return { error: "A folder can't move into itself or a folder inside it." };
      await tx.update(folder).set({ name: normalized.name, parentFolderId: input.parentFolderId }).where(eq(folder.id, id));
    } else {
      await tx.insert(folder).values({ id: randomUUID(), name: normalized.name, parentFolderId: input.parentFolderId });
    }
    return { ok: true };
  });
}
export async function addFolder(input: FolderInput): Promise<Result> { return writeFolder(input, "add"); }
export async function editFolder(id: string, input: FolderInput): Promise<Result> { return writeFolder(input, "edit", id); }
export async function deleteFolder(id: string): Promise<Result> {
  return mutate("folder", async (tx) => {
    if (typeof id !== "string") return null;
    const deleted = await tx.delete(folder).where(eq(folder.id, id)).returning({ id: folder.id });
    return deleted.length ? { ok: true } : null;
  });
}

async function writeEnvelope(input: EnvelopeInput, mode: "add" | "edit", id?: string): Promise<Result> {
  return mutate("envelope", async (tx) => {
    const normalized = normalizeName(input?.name);
    if ("error" in normalized) return normalized;
    if (!validParent(input?.folderId) || !await parentExists(tx, input.folderId)) return null;
    if (mode === "edit") {
      if (typeof id !== "string") return null;
      const changed = await tx.update(envelope).set({ name: normalized.name, folderId: input.folderId }).where(eq(envelope.id, id)).returning({ id: envelope.id });
      if (!changed.length) return null;
    } else {
      await tx.insert(envelope).values({ id: randomUUID(), name: normalized.name, folderId: input.folderId });
    }
    return { ok: true };
  });
}
export async function addEnvelope(input: EnvelopeInput): Promise<Result> { return writeEnvelope(input, "add"); }
export async function editEnvelope(id: string, input: EnvelopeInput): Promise<Result> { return writeEnvelope(input, "edit", id); }
export async function deleteEnvelope(id: string): Promise<Result> {
  return mutate("envelope", async (tx) => {
    if (typeof id !== "string") return null;
    if ((await tx.select({ id: payeeMapping.id }).from(payeeMapping).where(eq(payeeMapping.envelopeId, id)).limit(1)).length) {
      return { error: "This category is used by a mapping and can't be deleted." };
    }
    if ((await tx.select({ id: transactionNote.id }).from(transactionNote).where(eq(transactionNote.envelopeId, id)).limit(1)).length) {
      return { error: "This category is used by a note and can't be deleted." };
    }
    const deleted = await tx.delete(envelope).where(eq(envelope.id, id)).returning({ id: envelope.id });
    return deleted.length ? { ok: true } : null;
  });
}

async function writeCard(input: CardInput, mode: "add" | "edit", id?: string): Promise<Result> {
  return mutate("card", async (tx) => {
    const normalized = normalizeName(input?.name);
    if ("error" in normalized) return normalized;
    if (input?.format !== "amex" && input?.format !== "chase") return null;
    if (mode === "edit") {
      if (typeof id !== "string") return null;
      const changed = await tx.update(card).set({ name: normalized.name, format: input.format }).where(eq(card.id, id)).returning({ id: card.id });
      if (!changed.length) return null;
    } else {
      await tx.insert(card).values({ id: randomUUID(), name: normalized.name, format: input.format });
    }
    return { ok: true };
  });
}
export async function addCard(input: CardInput): Promise<Result> { return writeCard(input, "add"); }
export async function editCard(id: string, input: CardInput): Promise<Result> { return writeCard(input, "edit", id); }
export async function deleteCard(id: string): Promise<Result> {
  return mutate("card", async (tx) => {
    if (typeof id !== "string") return null;
    const deleted = await tx.delete(card).where(eq(card.id, id)).returning({ id: card.id });
    return deleted.length ? { ok: true } : null;
  });
}
