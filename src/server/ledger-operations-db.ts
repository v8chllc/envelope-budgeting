import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, or, sql } from "drizzle-orm";
import { budgetAccount, card, categoryTag, envelope, ledgerTransaction, tag, transactionLine } from "../db/budget-schema";
import { normalizeName } from "../lib/budget-name";
import { compareNames } from "../lib/budget-tree";
import { getDatabase } from "./database";
import { appendChange, type LedgerActor, type LedgerWriteTransaction, writeLedger } from "./ledger-write";
import type { Result } from "./budget-operations-db";

export type AccountInput = {
  name: string;
  kind: typeof budgetAccount.$inferInsert.kind;
  tagId?: string | null;
};
export type TagInput = { name: string };
export type CardDefaults = { accountId: string | null; tagId: string | null };

const userActor = (userId: string): LedgerActor => ({ kind: "user", id: userId });

function databaseCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return;
  if ("code" in error && typeof error.code === "string") return error.code;
  if ("cause" in error) return databaseCode(error.cause);
}

async function namedWrite(kind: "account" | "tag", action: (tx: LedgerWriteTransaction) => Promise<Result>): Promise<Result> {
  try {
    return await writeLedger(action);
  } catch (error) {
    if (databaseCode(error) === "23505") return { error: kind === "account" ? "An account with that name already exists." : "A tag with that name already exists." };
    throw new Error("Unable to update ledger settings.");
  }
}

export async function findAccount(tx: LedgerWriteTransaction, userId: string, id: unknown) {
  if (typeof id !== "string") return undefined;
  const [row] = await tx.select().from(budgetAccount).where(and(eq(budgetAccount.id, id), eq(budgetAccount.userId, userId)));
  return row;
}

export async function findTag(tx: LedgerWriteTransaction, userId: string, id: unknown) {
  if (typeof id !== "string") return undefined;
  const [row] = await tx.select().from(tag).where(and(eq(tag.id, id), eq(tag.userId, userId)));
  return row;
}

export async function getAccounts(userId: string) {
  return (await getDatabase().select().from(budgetAccount).where(eq(budgetAccount.userId, userId))).sort(compareNames);
}

export async function getTags(userId: string) {
  return (await getDatabase().select().from(tag).where(eq(tag.userId, userId))).sort(compareNames);
}

export async function getCategoryTags(userId: string) {
  return getDatabase().select({ envelopeId: categoryTag.envelopeId, tagId: categoryTag.tagId })
    .from(categoryTag).innerJoin(tag, eq(categoryTag.tagId, tag.id)).where(eq(tag.userId, userId));
}

export async function getCardDefaults(userId: string, id: string): Promise<CardDefaults | null> {
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    const [row] = await tx.select().from(card).where(eq(card.id, id));
    if (!row) return null;
    if (row.defaultAccountId !== null && !await findAccount(tx, userId, row.defaultAccountId)) return null;
    if (row.defaultTagId !== null && !await findTag(tx, userId, row.defaultTagId)) return null;
    return { accountId: row.defaultAccountId, tagId: row.defaultTagId };
  });
}

async function writeAccount(userId: string, actor: LedgerActor, input: AccountInput, id?: string): Promise<Result> {
  return namedWrite("account", async (tx) => {
    const name = normalizeName(input?.name);
    if ("error" in name) return name;
    if (!["checking", "savings", "cash"].includes(input?.kind)) return { error: "Choose an account kind." };
    const before = id === undefined ? undefined : await findAccount(tx, userId, id);
    if (id !== undefined && !before) return null;
    const tagId = input.tagId === undefined ? before?.tagId ?? null : input.tagId;
    if (tagId !== null && !await findTag(tx, userId, tagId)) return null;
    const values = { name: name.name, kind: input.kind, tagId };
    const [after] = before
      ? await tx.update(budgetAccount).set(values).where(eq(budgetAccount.id, before.id)).returning()
      : await tx.insert(budgetAccount).values({ id: randomUUID(), userId, ...values }).returning();
    await appendChange(tx, userId, actor, { entity: "account", entityId: after.id, before: before ?? null, after });
    return { ok: true };
  });
}

export async function addAccount(userId: string, input: AccountInput, actor = userActor(userId)) {
  return writeAccount(userId, actor, input);
}
export async function editAccount(userId: string, id: string, input: AccountInput, actor = userActor(userId)) {
  if (typeof id !== "string") return null;
  return writeAccount(userId, actor, input, id);
}

export async function deleteAccount(userId: string, id: string, actor = userActor(userId)): Promise<Result> {
  return writeLedger(async (tx) => {
    const before = await findAccount(tx, userId, id);
    if (!before) return null;
    const transactions = await tx.select({ id: ledgerTransaction.id }).from(ledgerTransaction)
      .where(or(eq(ledgerTransaction.accountId, id), eq(ledgerTransaction.otherAccountId, id))).limit(1);
    if (transactions.length) return { error: "This account is used by a transaction and can't be deleted." };
    const defaults = await tx.select({ id: card.id }).from(card).where(eq(card.defaultAccountId, id)).limit(1);
    if (defaults.length) return { error: "This account is a card's default paying account and can't be deleted." };
    await tx.delete(budgetAccount).where(eq(budgetAccount.id, id));
    await appendChange(tx, userId, actor, { entity: "account", entityId: id, before, after: null });
    return { ok: true };
  });
}

async function writeTag(userId: string, actor: LedgerActor, input: TagInput, id?: string): Promise<Result> {
  return namedWrite("tag", async (tx) => {
    const name = normalizeName(input?.name);
    if ("error" in name) return name;
    const before = id === undefined ? undefined : await findTag(tx, userId, id);
    if (id !== undefined && !before) return null;
    const [after] = before
      ? await tx.update(tag).set({ name: name.name }).where(eq(tag.id, before.id)).returning()
      : await tx.insert(tag).values({ id: randomUUID(), userId, name: name.name }).returning();
    await appendChange(tx, userId, actor, { entity: "tag", entityId: after.id, before: before ?? null, after });
    return { ok: true };
  });
}

export async function addTag(userId: string, input: TagInput, actor = userActor(userId)) {
  return writeTag(userId, actor, input);
}
export async function editTag(userId: string, id: string, input: TagInput, actor = userActor(userId)) {
  if (typeof id !== "string") return null;
  return writeTag(userId, actor, input, id);
}

export async function setAccountTag(userId: string, id: string, tagId: string | null, actor = userActor(userId)): Promise<Result> {
  return writeLedger(async (tx) => {
    const before = await findAccount(tx, userId, id);
    if (!before || (tagId !== null && !await findTag(tx, userId, tagId))) return null;
    const [after] = await tx.update(budgetAccount).set({ tagId }).where(eq(budgetAccount.id, id)).returning();
    await appendChange(tx, userId, actor, { entity: "account", entityId: id, before, after });
    return { ok: true };
  });
}

export async function setCategoryTag(userId: string, envelopeId: string, tagId: string, assigned: boolean, actor = userActor(userId)): Promise<Result> {
  return writeLedger(async (tx) => {
    if (typeof envelopeId !== "string" || typeof assigned !== "boolean" || !await findTag(tx, userId, tagId)) return null;
    const [category] = await tx.select({ id: envelope.id }).from(envelope).where(eq(envelope.id, envelopeId));
    if (!category) return null;
    const link = { envelopeId, tagId };
    const predicate = and(eq(categoryTag.envelopeId, envelopeId), eq(categoryTag.tagId, tagId));
    const [before] = await tx.select().from(categoryTag).where(predicate);
    if (assigned && !before) {
      await tx.insert(categoryTag).values(link);
      await appendChange(tx, userId, actor, { entity: "category_tag", entityId: JSON.stringify([envelopeId, tagId]), before: null, after: link });
    } else if (!assigned && before) {
      await tx.delete(categoryTag).where(predicate);
      await appendChange(tx, userId, actor, { entity: "category_tag", entityId: JSON.stringify([envelopeId, tagId]), before, after: null });
    }
    return { ok: true };
  });
}

export async function setCardDefaults(userId: string, id: string, input: CardDefaults, actor = userActor(userId)): Promise<Result> {
  return writeLedger(async (tx) => {
    if (!input || typeof id !== "string") return null;
    const [before] = await tx.select().from(card).where(eq(card.id, id));
    if (!before) return null;
    for (const accountId of [before.defaultAccountId, input.accountId]) {
      if (accountId !== null && !await findAccount(tx, userId, accountId)) return null;
    }
    for (const tagId of [before.defaultTagId, input.tagId]) {
      if (tagId !== null && !await findTag(tx, userId, tagId)) return null;
    }
    const [after] = await tx.update(card).set({ defaultAccountId: input.accountId, defaultTagId: input.tagId }).where(eq(card.id, id)).returning();
    await appendChange(tx, userId, actor, { entity: "card_defaults", entityId: id, before, after });
    return { ok: true };
  });
}

export async function deleteTag(userId: string, id: string, actor = userActor(userId)): Promise<Result> {
  return writeLedger(async (tx) => {
    const before = await findTag(tx, userId, id);
    if (!before) return null;
    const links = await tx.delete(categoryTag).where(eq(categoryTag.tagId, id)).returning();
    for (const link of links) {
      await appendChange(tx, userId, actor, { entity: "category_tag", entityId: JSON.stringify([link.envelopeId, id]), before: link, after: null });
    }
    const accounts = await tx.select().from(budgetAccount).where(and(eq(budgetAccount.userId, userId), eq(budgetAccount.tagId, id)));
    for (const account of accounts) {
      const [after] = await tx.update(budgetAccount).set({ tagId: null }).where(eq(budgetAccount.id, account.id)).returning();
      await appendChange(tx, userId, actor, { entity: "account", entityId: account.id, before: account, after });
    }
    const cards = await tx.select().from(card).where(eq(card.defaultTagId, id));
    for (const row of cards) {
      const [after] = await tx.update(card).set({ defaultTagId: null }).where(eq(card.id, row.id)).returning();
      await appendChange(tx, userId, actor, { entity: "card_defaults", entityId: row.id, before: row, after });
    }
    const transactions = await tx.select().from(ledgerTransaction).where(and(eq(ledgerTransaction.userId, userId), eq(ledgerTransaction.tagId, id)));
    for (const row of transactions) {
      const lines = await tx.select().from(transactionLine).where(eq(transactionLine.transactionId, row.id)).orderBy(transactionLine.position);
      const [after] = await tx.update(ledgerTransaction).set({ tagId: null }).where(eq(ledgerTransaction.id, row.id)).returning();
      await appendChange(tx, userId, actor, { entity: "transaction", entityId: row.id, batchId: row.batchId, before: { ...row, lines }, after: { ...after, lines } });
    }
    await tx.delete(tag).where(eq(tag.id, id));
    await appendChange(tx, userId, actor, { entity: "tag", entityId: id, before, after: null });
    return { ok: true };
  });
}
