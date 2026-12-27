import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { budgetAccount, card, categoryTag, envelope, fillLine, folder, payeeMapping, runRow, tag, transactionLine, transactionNote } from "../db/budget-schema";
import { normalizeName } from "../lib/budget-name";
import { compareNames, isFolderWithin } from "../lib/budget-tree";
import { deleteEnvelopeTargets } from "./target-operations-db";
import { getDatabase } from "./database";
import { appendChange, type LedgerActor, lockBudgetWrites, uniqueConstraint } from "./ledger-write";

export type Result = { ok: true; id?: string } | { error: string } | null;
type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>["transaction"]>[0]>[0];
export type FolderInput = { name: string; parentFolderId: string | null };
export type EnvelopeInput = { name: string; folderId: string | null };
export type CardInput = { name: string; format: "amex" | "chase" };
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
async function parentExists(tx: Transaction, userId: string, id: string | null): Promise<boolean> {
  return id === null || (await tx.select({ id: folder.id }).from(folder).where(and(eq(folder.id, id), eq(folder.userId, userId)))).length > 0;
}
async function mutate(kind: keyof typeof duplicate, action: (tx: Transaction) => Promise<Result>): Promise<Result> {
  try {
    return await getDatabase().transaction(async (tx) => {
      // All settings writers take this transaction-scoped lock before reading
      // ancestry. Waiting writers read the preceding commit, preventing cycles
      // from concurrent moves. No session-level lock survives the transaction.
      await lockBudgetWrites(tx);
      return action(tx);
    });
  } catch (error) {
    const code = databaseCode(error);
    const constraint = uniqueConstraint(error);
    if (constraint?.startsWith(`${kind}_`) && constraint.includes("_name_")) return { error: duplicate[kind] };
    if (code === "23503" && kind === "folder") return { error: notEmpty };
    throw new Error("Unable to update settings.");
  }
}

/** Project legacy references to inaccessible parents as owner-local roots. */
export async function readOwnedBudgetTree(tx: Transaction, userId: string) {
  const folders = await tx.select({ id: folder.id, name: folder.name, parentFolderId: folder.parentFolderId }).from(folder).where(eq(folder.userId, userId));
  const envelopes = await tx.select({ id: envelope.id, name: envelope.name, folderId: envelope.folderId }).from(envelope).where(eq(envelope.userId, userId));
  const folderIds = new Set(folders.map((item) => item.id));
  const ownedParent = (id: string | null) => id !== null && folderIds.has(id) ? id : null;
  return {
    folders: folders.map((item) => ({ ...item, parentFolderId: ownedParent(item.parentFolderId) })),
    envelopes: envelopes.map((item) => ({ ...item, folderId: ownedParent(item.folderId) })),
  };
}

export async function getBudgetTree(userId: string) {
  return getDatabase().transaction(async (tx) => {
    // One snapshot keeps envelopes and their folder ancestry consistent.
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    return readOwnedBudgetTree(tx, userId);
  });
}
export async function getCards(userId: string) {
  return (await getDatabase().select({ id: card.id, name: card.name, format: card.format }).from(card).where(eq(card.userId, userId))).sort(compareNames);
}

async function writeFolder(userId: string, input: FolderInput, actor: LedgerActor, mode: "add" | "edit", id?: string): Promise<Result> {
  return mutate("folder", async (tx) => {
    const normalized = normalizeName(input?.name);
    if ("error" in normalized) return normalized;
    if (!validParent(input?.parentFolderId) || !await parentExists(tx, userId, input.parentFolderId)) return null;
    if (mode === "edit") {
      if (typeof id !== "string") return null;
      const folders = await tx.select().from(folder).where(eq(folder.userId, userId));
      const before = folders.find((row) => row.id === id);
      if (!before) return null;
      if (isFolderWithin(input.parentFolderId, id, folders)) return { error: "A folder can't move into itself or a folder inside it." };
      const [after] = await tx.update(folder).set({ name: normalized.name, parentFolderId: input.parentFolderId }).where(and(eq(folder.id, id), eq(folder.userId, userId))).returning();
      await appendChange(tx, userId, actor, { entity: "folder", entityId: id, before, after });
      return { ok: true };
    }
    const [after] = await tx.insert(folder).values({ id: randomUUID(), userId, name: normalized.name, parentFolderId: input.parentFolderId }).returning();
    await appendChange(tx, userId, actor, { entity: "folder", entityId: after.id, before: null, after });
    return { ok: true, id: after.id };
  });
}
export async function addFolder(userId: string, input: FolderInput, actor: LedgerActor = { kind: "user", id: userId }): Promise<Result> { return writeFolder(userId, input, actor, "add"); }
export async function editFolder(userId: string, id: string, input: FolderInput, actor: LedgerActor = { kind: "user", id: userId }): Promise<Result> { return writeFolder(userId, input, actor, "edit", id); }
export async function deleteFolder(userId: string, id: string, actor: LedgerActor = { kind: "user", id: userId }): Promise<Result> {
  return mutate("folder", async (tx) => {
    if (typeof id !== "string") return null;
    const [before] = await tx.delete(folder).where(and(eq(folder.id, id), eq(folder.userId, userId))).returning();
    if (!before) return null;
    await appendChange(tx, userId, actor, { entity: "folder", entityId: id, before, after: null });
    return { ok: true };
  });
}

async function writeEnvelope(userId: string, input: EnvelopeInput, actor: LedgerActor, mode: "add" | "edit", id?: string): Promise<Result> {
  return mutate("envelope", async (tx) => {
    const normalized = normalizeName(input?.name);
    if ("error" in normalized) return normalized;
    if (!validParent(input?.folderId) || !await parentExists(tx, userId, input.folderId)) return null;
    if (mode === "edit") {
      if (typeof id !== "string") return null;
      const [before] = await tx.select().from(envelope).where(and(eq(envelope.id, id), eq(envelope.userId, userId)));
      if (!before) return null;
      const [after] = await tx.update(envelope).set({ name: normalized.name, folderId: input.folderId }).where(and(eq(envelope.id, id), eq(envelope.userId, userId))).returning();
      await appendChange(tx, userId, actor, { entity: "envelope", entityId: id, before, after });
      return { ok: true };
    }
    const [after] = await tx.insert(envelope).values({ id: randomUUID(), userId, name: normalized.name, folderId: input.folderId }).returning();
    await appendChange(tx, userId, actor, { entity: "envelope", entityId: after.id, before: null, after });
    return { ok: true, id: after.id };
  });
}
export async function addEnvelope(userId: string, input: EnvelopeInput, actor: LedgerActor = { kind: "user", id: userId }): Promise<Result> { return writeEnvelope(userId, input, actor, "add"); }
export async function editEnvelope(userId: string, id: string, input: EnvelopeInput, actor: LedgerActor = { kind: "user", id: userId }): Promise<Result> { return writeEnvelope(userId, input, actor, "edit", id); }
export async function deleteEnvelope(userId: string, id: string, actor: LedgerActor = { kind: "user", id: userId }): Promise<Result> {
  return mutate("envelope", async (tx) => {
    if (typeof id !== "string") return null;
    if (!(await tx.select({ id: envelope.id }).from(envelope).where(and(eq(envelope.id, id), eq(envelope.userId, userId)))).length) return null;
    if ((await tx.select({ id: fillLine.fillId }).from(fillLine).where(eq(fillLine.envelopeId, id)).limit(1)).length) {
      return { error: "This category is used by a fill and can't be deleted." };
    }
    if ((await tx.select({ id: transactionLine.transactionId }).from(transactionLine).where(eq(transactionLine.envelopeId, id)).limit(1)).length) {
      return { error: "This category is used by a transaction and can't be deleted." };
    }
    if ((await tx.select({ id: payeeMapping.id }).from(payeeMapping).where(eq(payeeMapping.envelopeId, id)).limit(1)).length) {
      return { error: "This category is used by a mapping and can't be deleted." };
    }
    if ((await tx.select({ id: transactionNote.id }).from(transactionNote).where(eq(transactionNote.envelopeId, id)).limit(1)).length) {
      return { error: "This category is used by a note and can't be deleted." };
    }
    if ((await tx.select({ id: runRow.id }).from(runRow).where(eq(runRow.envelopeId, id)).limit(1)).length) {
      return { error: "This category is used in a card's latest run and can't be deleted." };
    }
    const links = await tx.select({ envelopeId: categoryTag.envelopeId, tagId: categoryTag.tagId, owner: tag.userId })
      .from(categoryTag).innerJoin(tag, eq(categoryTag.tagId, tag.id)).where(eq(categoryTag.envelopeId, id));
    await tx.delete(categoryTag).where(eq(categoryTag.envelopeId, id));
    for (const { owner, ...link } of links) {
      await appendChange(tx, owner, actor, {
        entity: "category_tag", entityId: JSON.stringify([id, link.tagId]), before: link, after: null,
      });
    }
    await deleteEnvelopeTargets(tx, userId, id, actor);
    const [before] = await tx.delete(envelope).where(and(eq(envelope.id, id), eq(envelope.userId, userId))).returning();
    if (!before) return null;
    await appendChange(tx, userId, actor, { entity: "envelope", entityId: id, before, after: null });
    return { ok: true };
  });
}

async function writeCard(userId: string, input: CardInput, mode: "add" | "edit", id?: string): Promise<Result> {
  return mutate("card", async (tx) => {
    const normalized = normalizeName(input?.name);
    if ("error" in normalized) return normalized;
    if (input?.format !== "amex" && input?.format !== "chase") return null;
    if (mode === "edit") {
      if (typeof id !== "string") return null;
      const changed = await tx.update(card).set({ name: normalized.name, format: input.format }).where(and(eq(card.id, id), eq(card.userId, userId))).returning({ id: card.id });
      if (!changed.length) return null;
    } else {
      await tx.insert(card).values({ id: randomUUID(), userId, name: normalized.name, format: input.format });
    }
    return { ok: true };
  });
}
export async function addCard(userId: string, input: CardInput): Promise<Result> { return writeCard(userId, input, "add"); }
export async function editCard(userId: string, id: string, input: CardInput): Promise<Result> { return writeCard(userId, input, "edit", id); }
export async function deleteCard(userId: string, id: string, actor: LedgerActor = { kind: "user", id: userId }): Promise<Result> {
  return mutate("card", async (tx) => {
    if (typeof id !== "string") return null;
    const [deleted] = await tx.delete(card).where(and(eq(card.id, id), eq(card.userId, userId))).returning();
    if (!deleted) return null;
    if (deleted.defaultAccountId || deleted.defaultTagId) {
      const [account] = deleted.defaultAccountId ? await tx.select().from(budgetAccount).where(eq(budgetAccount.id, deleted.defaultAccountId)) : [];
      const [defaultTag] = deleted.defaultTagId ? await tx.select().from(tag).where(eq(tag.id, deleted.defaultTagId)) : [];
      await appendChange(tx, account?.userId ?? defaultTag?.userId ?? userId, actor, {
        entity: "card_defaults", entityId: id, before: deleted, after: null,
      });
    }
    return { ok: true };
  });
}
