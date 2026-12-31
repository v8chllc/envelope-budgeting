import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, or, sql } from "drizzle-orm";
import { budgetAccount, card, categoryTag, changeLog, envelope, fill, fillLine, importBatch, importPreview, ledgerTransaction, tag, transactionLine } from "../db/budget-schema";
import { splitCents } from "../lib/split-cents";
import { normalizeName } from "../lib/budget-name";
import { compareNames } from "../lib/budget-tree";
import { getDatabase } from "./database";
import { appendChange, type LedgerActor, type LedgerWriteTransaction, uniqueConstraint, writeLedger } from "./ledger-write";
import type { Result } from "./budget-operations-db";

export type AccountInput = {
  name: string;
  kind: typeof budgetAccount.$inferInsert.kind;
  tagId?: string | null;
  minimumBalanceCents?: number | null;
};
export type TagInput = { name: string };
export type CardDefaults = { accountId: string | null; tagId: string | null };

const userActor = (userId: string): LedgerActor => ({ kind: "user", id: userId });

async function settingsWrite(action: (tx: LedgerWriteTransaction) => Promise<Result>): Promise<Result> {
  try {
    return await writeLedger(action);
  } catch (error) {
    const constraint = uniqueConstraint(error);
    if (constraint === "budget_account_name_unique") return { error: "An account with that name already exists." };
    if (constraint === "tag_name_unique") return { error: "A tag with that name already exists." };
    // Database exceptions can contain complete financial query parameters.
    throw new Error("Unable to update ledger settings.");
  }
}

async function findAccount(tx: LedgerWriteTransaction, userId: string, id: unknown) {
  if (!validText(id)) return undefined;
  const [row] = await tx.select().from(budgetAccount).where(and(eq(budgetAccount.id, id), eq(budgetAccount.userId, userId)));
  return row;
}

async function findTag(tx: LedgerWriteTransaction, userId: string, id: unknown) {
  if (!validText(id)) return undefined;
  const [row] = await tx.select().from(tag).where(and(eq(tag.id, id), eq(tag.userId, userId)));
  return row;
}

export async function getAccounts(userId: string) {
  return readLedger(async (tx) => (await tx.select().from(budgetAccount).where(eq(budgetAccount.userId, userId))).sort(compareNames));
}

export async function getTags(userId: string) {
  return readLedger(async (tx) => (await tx.select().from(tag).where(eq(tag.userId, userId))).sort(compareNames));
}

export async function getCategoryTags(userId: string) {
  return readLedger(async (tx) => tx.select({ envelopeId: categoryTag.envelopeId, tagId: categoryTag.tagId })
    .from(categoryTag).innerJoin(tag, eq(categoryTag.tagId, tag.id))
    .innerJoin(envelope, eq(categoryTag.envelopeId, envelope.id))
    .where(and(eq(tag.userId, userId), eq(envelope.userId, userId))));
}

export async function getCardDefaults(userId: string, id: string): Promise<CardDefaults | null> {
  return readLedger(async (tx) => {
    const [row] = await tx.select().from(card).where(and(eq(card.id, id), eq(card.userId, userId)));
    if (!row) return null;
    if (row.defaultAccountId !== null && !await findAccount(tx, userId, row.defaultAccountId)) return null;
    if (row.defaultTagId !== null && !await findTag(tx, userId, row.defaultTagId)) return null;
    return { accountId: row.defaultAccountId, tagId: row.defaultTagId };
  });
}

async function writeAccount(userId: string, actor: LedgerActor, input: AccountInput, id?: string): Promise<Result> {
  return settingsWrite(async (tx) => {
    const name = normalizeName(input?.name);
    if ("error" in name) return name;
    if (!["checking", "savings", "cash"].includes(input?.kind)) return { error: "Choose an account kind." };
    const before = id === undefined ? undefined : await findAccount(tx, userId, id);
    if (id !== undefined && !before) return null;
    const tagId = input.tagId === undefined ? before?.tagId ?? null : input.tagId;
    if (tagId !== null && !await findTag(tx, userId, tagId)) return null;
    const minimumBalanceCents = input.minimumBalanceCents === undefined
      ? before?.minimumBalanceCents ?? null
      : input.minimumBalanceCents;
    if (minimumBalanceCents !== null && (!Number.isSafeInteger(minimumBalanceCents) || minimumBalanceCents <= 0)) {
      return { error: "Enter a positive minimum balance in whole cents." };
    }
    const values = { name: name.name, kind: input.kind, tagId, minimumBalanceCents };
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
  return settingsWrite(async (tx) => {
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
  return settingsWrite(async (tx) => {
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
  return settingsWrite(async (tx) => {
    const before = await findAccount(tx, userId, id);
    if (!before || (tagId !== null && !await findTag(tx, userId, tagId))) return null;
    const [after] = await tx.update(budgetAccount).set({ tagId }).where(eq(budgetAccount.id, id)).returning();
    await appendChange(tx, userId, actor, { entity: "account", entityId: id, before, after });
    return { ok: true };
  });
}

export async function setCategoryTag(userId: string, envelopeId: string, tagId: string, assigned: boolean, actor = userActor(userId)): Promise<Result> {
  return settingsWrite(async (tx) => {
    if (typeof envelopeId !== "string" || typeof assigned !== "boolean" || !await findTag(tx, userId, tagId)) return null;
    const [category] = await tx.select({ id: envelope.id }).from(envelope).where(and(eq(envelope.id, envelopeId), eq(envelope.userId, userId)));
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
  return settingsWrite(async (tx) => {
    if (!input || typeof id !== "string") return null;
    const [before] = await tx.select().from(card).where(and(eq(card.id, id), eq(card.userId, userId)));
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
  return settingsWrite(async (tx) => {
    const before = await findTag(tx, userId, id);
    if (!before) return null;
    const linkedCategories = await tx.select({ owner: envelope.userId }).from(categoryTag)
      .innerJoin(envelope, eq(categoryTag.envelopeId, envelope.id)).where(eq(categoryTag.tagId, id));
    const cards = await tx.select().from(card).where(eq(card.defaultTagId, id));
    if (linkedCategories.some(({ owner }) => owner !== userId) || cards.some((row) => row.userId !== userId)) return null;
    const links = await tx.delete(categoryTag).where(eq(categoryTag.tagId, id)).returning();
    for (const link of links) {
      await appendChange(tx, userId, actor, { entity: "category_tag", entityId: JSON.stringify([link.envelopeId, id]), before: link, after: null });
    }
    const accounts = await tx.select().from(budgetAccount).where(and(eq(budgetAccount.userId, userId), eq(budgetAccount.tagId, id)));
    for (const account of accounts) {
      const [after] = await tx.update(budgetAccount).set({ tagId: null }).where(eq(budgetAccount.id, account.id)).returning();
      await appendChange(tx, userId, actor, { entity: "account", entityId: account.id, before: account, after });
    }
    for (const row of cards) {
      const [after] = await tx.update(card).set({ defaultTagId: null }).where(eq(card.id, row.id)).returning();
      await appendChange(tx, userId, actor, { entity: "card_defaults", entityId: row.id, before: row, after });
    }
    const transactions = await tx.select().from(ledgerTransaction).where(and(eq(ledgerTransaction.userId, userId), eq(ledgerTransaction.tagId, id)));
    for (const row of transactions) {
      const lines = await readLines(tx, row.id);
      const [after] = await tx.update(ledgerTransaction).set({ tagId: null }).where(eq(ledgerTransaction.id, row.id)).returning();
      await appendChange(tx, userId, actor, { entity: "transaction", entityId: row.id, batchId: row.batchId, before: { ...row, lines }, after: { ...after, lines } });
    }
    await tx.delete(tag).where(eq(tag.id, id));
    await appendChange(tx, userId, actor, { entity: "tag", entityId: id, before, after: null });
    return { ok: true };
  });
}

export type TransactionLineInput = { envelopeId: string | null; amountCents: number };
type TransactionFields = {
  accountId: string;
  otherAccountId?: string | null;
  kind: typeof ledgerTransaction.$inferInsert.kind;
  date: string;
  payee: string;
  amountCents: number;
  cleared?: boolean;
  notes?: string;
  tagId?: string | null;
  lines: TransactionLineInput[];
};
export type TransactionInput = TransactionFields & { source: string; sourceId?: string | null };
export type TransactionEdit = TransactionFields & { source?: string; sourceId?: string | null };
type LedgerRow = typeof ledgerTransaction.$inferSelect;
type TransactionSnapshot = LedgerRow & { lines: (typeof transactionLine.$inferSelect)[] };
type Prepared = Omit<LedgerRow, "id" | "userId" | "batchId"> & { lines: TransactionLineInput[] };
type Refusal = { error: string } | null;
type TransactionCreateResult = { ok: true; id: string } | Refusal;
type BatchCreateResult = { ok: true; batchId: string; transactionIds: string[] } | Refusal;

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function validText(value: unknown): value is string {
  return typeof value === "string" && !value.includes("\0");
}

async function readLines(tx: LedgerWriteTransaction, id: string) {
  return tx.select().from(transactionLine).where(eq(transactionLine.transactionId, id)).orderBy(transactionLine.position);
}

async function withLines(tx: LedgerWriteTransaction, row: LedgerRow): Promise<TransactionSnapshot> {
  return { ...row, lines: await readLines(tx, row.id) };
}

async function findTransaction(tx: LedgerWriteTransaction, userId: string, id: unknown) {
  if (typeof id !== "string") return undefined;
  const [row] = await tx.select().from(ledgerTransaction).where(and(eq(ledgerTransaction.userId, userId), eq(ledgerTransaction.id, id)));
  return row;
}

async function findBatch(tx: LedgerWriteTransaction, userId: string, id: unknown) {
  if (typeof id !== "string") return undefined;
  const [row] = await tx.select().from(importBatch).where(and(eq(importBatch.userId, userId), eq(importBatch.id, id)));
  return row;
}

export class BalanceRangeError extends Error {}

export async function readLedger<T>(action: (tx: LedgerWriteTransaction) => Promise<T>): Promise<T> {
  try {
    return await getDatabase().transaction(async (tx) => {
      await tx.execute(sql`set transaction isolation level repeatable read, read only`);
      return action(tx);
    });
  } catch (error) {
    if (error instanceof BalanceRangeError) throw error;
    throw new Error("Unable to read the transaction ledger.");
  }
}
function publicTransaction(snapshot: TransactionSnapshot) {
  const { importFingerprint, ...transaction } = snapshot;
  // Internal duplicate metadata is not part of the existing read interface.
  void importFingerprint;
  return transaction;
}

export async function getTransactions(userId: string) {
  return readLedger(async (tx) => {
    const rows = await tx.select().from(ledgerTransaction).where(eq(ledgerTransaction.userId, userId));
    const transactions: TransactionSnapshot[] = [];
    for (const row of rows) transactions.push(await withLines(tx, row));
    return transactions.map(publicTransaction);
  });
}
export async function getTransaction(userId: string, id: string) {
  return readLedger(async (tx) => {
    const row = await findTransaction(tx, userId, id);
    return row ? publicTransaction(await withLines(tx, row)) : null;
  });
}
export async function getBatches(userId: string) {
  return readLedger(async (tx) => tx.select().from(importBatch).where(eq(importBatch.userId, userId)));
}
export async function getBatch(userId: string, id: string) {
  return readLedger(async (tx) => await findBatch(tx, userId, id) ?? null);
}
export async function getChangeLog(userId: string) {
  return readLedger(async (tx) => tx.select().from(changeLog).where(eq(changeLog.userId, userId)).orderBy(changeLog.at, changeLog.id));
}

async function prepareTransaction(tx: LedgerWriteTransaction, userId: string, input: TransactionEdit, before?: LedgerRow, missingCategoryIsNotFound = false): Promise<{ value: Prepared } | Refusal> {
  if (!input || !["expense", "income", "transfer", "adjustment"].includes(input.kind)) return { error: "Choose a transaction kind." };
  const account = await findAccount(tx, userId, input.accountId);
  if (!account) return null;
  if (!validDate(input.date)) return { error: "Choose a valid date." };
  if (!Number.isSafeInteger(input.amountCents)) return { error: "Enter an amount in whole cents." };
  if (!validText(input.payee)) return { error: "Enter a valid payee." };
  const notes = input.notes === undefined ? before?.notes ?? "" : input.notes;
  if (!validText(notes)) return { error: "Enter valid notes." };
  const cleared = input.cleared === undefined ? before?.cleared ?? false : input.cleared;
  if (typeof cleared !== "boolean") return { error: "Choose a valid cleared status." };
  const source = input.source === undefined ? before?.source : input.source;
  const sourceId = input.sourceId === undefined ? before?.sourceId ?? null : input.sourceId;
  if (!validText(source) || !source.trim() || (sourceId !== null && !validText(sourceId))) return { error: "Enter a valid source." };
  if (before && (source !== before.source || sourceId !== before.sourceId)) return { error: "A saved transaction's source cannot be changed." };
  const tagId = input.tagId === undefined ? (before ? before.tagId : account.tagId) : input.tagId;
  if (tagId !== null && !await findTag(tx, userId, tagId)) return null;
  const otherAccountId = input.otherAccountId ?? null;
  if (!Array.isArray(input.lines)) return { error: "Enter transaction lines." };
  if (input.kind === "transfer") {
    if (otherAccountId === null || otherAccountId === account.id) return { error: "Choose another account for the transfer." };
    if (!await findAccount(tx, userId, otherAccountId)) return null;
    if (input.lines.length) return { error: "A transfer cannot have category lines." };
  } else {
    if (otherAccountId !== null) return { error: "Only a transfer can name another account." };
    if (!input.lines.length) return { error: "Enter at least one transaction line." };
    let sum = BigInt(0);
    for (const line of input.lines) {
      if (!line || !Number.isSafeInteger(line.amountCents)) return { error: "Enter line amounts in whole cents." };
      if (line.envelopeId !== null) {
        if (!validText(line.envelopeId)) return { error: "Choose a valid category." };
        const [category] = await tx.select({ id: envelope.id }).from(envelope).where(and(eq(envelope.id, line.envelopeId), eq(envelope.userId, userId)));
        if (!category) return missingCategoryIsNotFound ? null : { error: "Choose a valid category." };
      }
      sum += BigInt(line.amountCents);
    }
    if (sum !== BigInt(input.amountCents)) return { error: "Transaction lines must sum to the amount." };
  }
  return {
    value: {
      accountId: account.id, otherAccountId, kind: input.kind, date: input.date, payee: input.payee,
      amountCents: input.amountCents, cleared, notes, tagId, source, sourceId,
      importFingerprint: before?.importFingerprint ?? null,
      lines: input.lines.map(({ envelopeId, amountCents }) => ({ envelopeId, amountCents })),
    },
  };
}

async function saveLines(tx: LedgerWriteTransaction, id: string, lines: TransactionLineInput[]) {
  if (!lines.length) return [];
  return tx.insert(transactionLine).values(lines.map((line, position) => ({ transactionId: id, position, ...line }))).returning();
}

async function createTransaction(tx: LedgerWriteTransaction, userId: string, actor: LedgerActor, prepared: Prepared, batchId: string | null) {
  const { lines, ...values } = prepared;
  const [row] = await tx.insert(ledgerTransaction).values({ id: randomUUID(), userId, batchId, ...values }).returning();
  const storedLines = await saveLines(tx, row.id, lines);
  await appendChange(tx, userId, actor, { entity: "transaction", entityId: row.id, batchId, before: null, after: { ...row, lines: storedLines } });
  return row.id;
}

async function transactionWrite<T>(action: (tx: LedgerWriteTransaction) => Promise<T>): Promise<T | { error: string }> {
  try {
    return await writeLedger(action);
  } catch (error) {
    if (uniqueConstraint(error) === "ledger_transaction_source_unique") return { error: "A transaction with that source ID already exists on the account." };
    throw new Error("Unable to update the transaction ledger.");
  }
}

/** Create a validated transaction inside the caller's locked ledger write. */
export async function addTransactionInWrite(tx: LedgerWriteTransaction, userId: string, input: TransactionInput, actor = userActor(userId)): Promise<TransactionCreateResult> {
  const prepared = await prepareTransaction(tx, userId, input, undefined, actor.kind === "mcp");
  if (!prepared || "error" in prepared) return prepared;
  const id = await createTransaction(tx, userId, actor, prepared.value, null);
  return { ok: true, id };
}

export async function addTransaction(userId: string, input: TransactionInput, actor = userActor(userId)): Promise<TransactionCreateResult> {
  return transactionWrite((tx) => addTransactionInWrite(tx, userId, input, actor));
}

export function protectedChange(before: TransactionSnapshot, after: Prepared) {
  return before.amountCents !== after.amountCents || before.accountId !== after.accountId ||
    before.otherAccountId !== after.otherAccountId || before.date !== after.date || before.kind !== after.kind ||
    before.lines.length !== after.lines.length || before.lines.some((line, position) =>
      line.envelopeId !== after.lines[position].envelopeId || line.amountCents !== after.lines[position].amountCents);
}

async function applyTransactionEdit(tx: LedgerWriteTransaction, userId: string, actor: LedgerActor, before: TransactionSnapshot, prepared: Prepared): Promise<Result> {
  const { lines, ...values } = prepared;
  const id = before.id;
  const blockUndo = before.batchId && protectedChange(before, prepared);
  const [after] = await tx.update(ledgerTransaction).set(values).where(eq(ledgerTransaction.id, id)).returning();
  await tx.delete(transactionLine).where(eq(transactionLine.transactionId, id));
  const storedLines = await saveLines(tx, id, lines);
  await appendChange(tx, userId, actor, { entity: "transaction", entityId: id, batchId: before.batchId, before, after: { ...after, lines: storedLines } });
  if (blockUndo && before.batchId) {
    const batch = await findBatch(tx, userId, before.batchId);
    if (!batch) throw new Error("Missing transaction batch.");
    if (!batch.undoBlocked) {
      const [updated] = await tx.update(importBatch).set({ undoBlocked: true }).where(eq(importBatch.id, batch.id)).returning();
      await appendChange(tx, userId, actor, { entity: "batch", entityId: batch.id, batchId: batch.id, before: batch, after: updated });
    }
  }
  return { ok: true };
}

export async function editTransaction(userId: string, id: string, input: TransactionEdit, actor = userActor(userId)): Promise<Result> {
  return transactionWrite(async (tx) => {
    const row = await findTransaction(tx, userId, id);
    if (!row) return null;
    const before = await withLines(tx, row);
    const prepared = await prepareTransaction(tx, userId, input, row, actor.kind === "mcp");
    if (!prepared || "error" in prepared) return prepared;
    return applyTransactionEdit(tx, userId, actor, before, prepared.value);
  });
}

export async function setTransactionCleared(userId: string, id: string, cleared: boolean, actor = userActor(userId)): Promise<Result> {
  return transactionWrite(async (tx) => {
    const row = await findTransaction(tx, userId, id);
    if (!row) return null;
    const before = await withLines(tx, row);
    const prepared = await prepareTransaction(tx, userId, { ...before, cleared }, row, actor.kind === "mcp");
    if (!prepared || "error" in prepared) return prepared;
    return applyTransactionEdit(tx, userId, actor, before, prepared.value);
  });
}

async function removeTransaction(tx: LedgerWriteTransaction, userId: string, actor: LedgerActor, row: LedgerRow) {
  const before = await withLines(tx, row);
  const linked = await tx.select().from(fill).where(and(eq(fill.userId, userId), eq(fill.depositId, row.id)));
  for (const saved of linked) {
    const lines = await tx.select().from(fillLine).where(eq(fillLine.fillId, saved.id));
    await tx.update(fill).set({ depositId: null }).where(eq(fill.id, saved.id));
    await appendChange(tx, userId, actor, { entity: "fill", entityId: saved.id, batchId: row.batchId,
      before: { ...saved, lines }, after: { ...saved, depositId: null, lines } });
  }
  await tx.delete(ledgerTransaction).where(eq(ledgerTransaction.id, row.id));
  await appendChange(tx, userId, actor, { entity: "transaction", entityId: row.id, batchId: row.batchId, before, after: null });
}

export async function deleteTransaction(userId: string, id: string, actor = userActor(userId)): Promise<Result> {
  return transactionWrite(async (tx) => {
    const row = await findTransaction(tx, userId, id);
    if (!row) return null;
    await removeTransaction(tx, userId, actor, row);
    return { ok: true as const };
  });
}

export async function saveBatch(userId: string, inputs: TransactionInput[], actor = userActor(userId)): Promise<BatchCreateResult> {
  return transactionWrite(async (tx) => {
    if (!Array.isArray(inputs) || !inputs.length) return { error: "Enter at least one transaction." };
    const prepared: Prepared[] = [];
    for (const input of inputs) {
      const result = await prepareTransaction(tx, userId, input, undefined, actor.kind === "mcp");
      if (!result || "error" in result) return result;
      prepared.push(result.value);
    }
    return createBatch(tx, userId, actor, prepared);
  });
}

async function createBatch(tx: LedgerWriteTransaction, userId: string, actor: LedgerActor, prepared: Prepared[]): Promise<BatchCreateResult> {
  const [batch] = await tx.insert(importBatch).values({ id: randomUUID(), userId }).returning();
  await appendChange(tx, userId, actor, { entity: "batch", entityId: batch.id, batchId: batch.id, before: null, after: batch });
  const transactionIds: string[] = [];
  for (const input of prepared) transactionIds.push(await createTransaction(tx, userId, actor, input, batch.id));
  return { ok: true, batchId: batch.id, transactionIds };
}

type PreviewRow = { status: "added" | "skipped" | "refused"; reason: string };
type PreviewResult = { previewId: string; rows: PreviewRow[] };

function fingerprintBase(row: Pick<LedgerRow, "accountId" | "date" | "amountCents" | "payee">) {
  return JSON.stringify([row.accountId, row.date, row.amountCents, row.payee]);
}

function fingerprint(base: string, ordinal: number) {
  return createHash("sha256").update(JSON.stringify([base, ordinal])).digest("hex");
}

function sourceIdentity(row: Pick<LedgerRow, "accountId" | "source" | "sourceId">) {
  return row.sourceId ? JSON.stringify([row.accountId, row.source, row.sourceId]) : null;
}

async function changeCount(tx: LedgerWriteTransaction, userId: string) {
  const [row] = await tx.select({ count: sql<string>`count(*)::text` }).from(changeLog).where(eq(changeLog.userId, userId));
  return row.count;
}

export async function previewImport(userId: string, inputs: unknown[]): Promise<PreviewResult> {
  try {
    return await writeLedger(async (tx) => {
      const stored = await tx.select().from(ledgerTransaction).where(eq(ledgerTransaction.userId, userId));
      const sources = new Set(stored.map(sourceIdentity).filter((id) => id !== null));
      const fingerprints = new Set(stored.map((row) => row.importFingerprint).filter((id) => id !== null));
      const inputSources = new Set(inputs.flatMap((input) => {
        if (!input || typeof input !== "object") return [];
        const row = input as LedgerRow;
        return typeof row.accountId === "string" && typeof row.source === "string" && typeof row.sourceId === "string" ? [sourceIdentity(row)] : [];
      }).filter((id) => id !== null));
      const legacyCounts = new Map<string, number>();
      for (const row of stored) {
        const identity = sourceIdentity(row);
        if (row.batchId && !row.importFingerprint && !(identity && inputSources.has(identity))) {
          const base = fingerprintBase(row);
          legacyCounts.set(base, (legacyCounts.get(base) ?? 0) + 1);
        }
      }

      const rows: PreviewRow[] = [];
      const accepted: Prepared[] = [];
      const occurrences = new Map<string, number>();
      const legacyOccurrences = new Map<string, number>();
      for (const input of inputs) {
        const candidate = input as TransactionInput | null;
        // Count occurrences from the export order even when a row's other
        // fields are refused. Repairing a category or line on a later import
        // must not shift the identities of the subsequent identical rows.
        let hash: string | null = null;
        let duplicateFingerprint = false;
        if (candidate && typeof candidate.accountId === "string" && validDate(candidate.date) &&
            Number.isSafeInteger(candidate.amountCents) && validText(candidate.payee)) {
          const base = fingerprintBase(candidate);
          const ordinal = (occurrences.get(base) ?? 0) + 1;
          occurrences.set(base, ordinal);
          hash = fingerprint(base, ordinal);
          const identity = typeof candidate.source === "string" && typeof candidate.sourceId === "string" ? sourceIdentity({ accountId: candidate.accountId, source: candidate.source, sourceId: candidate.sourceId }) : null;
          const legacyOrdinal = (legacyOccurrences.get(base) ?? 0) + (identity && sources.has(identity) ? 0 : 1);
          legacyOccurrences.set(base, legacyOrdinal);
          duplicateFingerprint = fingerprints.has(hash) || (!(identity && sources.has(identity)) && legacyOrdinal <= (legacyCounts.get(base) ?? 0));
        }
        const prepared = await prepareTransaction(tx, userId, input as TransactionInput, undefined, true);
        if (!prepared || "error" in prepared) {
          rows.push({ status: "refused", reason: prepared?.error ?? "Record not found." });
          continue;
        }
        const id = sourceIdentity(prepared.value);
        if (!hash) throw new Error("Missing import fingerprint.");
        if ((id && sources.has(id)) || duplicateFingerprint) {
          rows.push({ status: "skipped", reason: "Transaction already imported." });
          continue;
        }
        if (id) sources.add(id);
        fingerprints.add(hash);
        accepted.push({ ...prepared.value, importFingerprint: hash });
        rows.push({ status: "added", reason: "Ready to import." });
      }
      const previewId = randomUUID();
      await tx.insert(importPreview).values({
        id: previewId, userId, changeCount: await changeCount(tx, userId), transactions: accepted,
      });
      return { previewId, rows };
    });
  } catch {
    throw new Error("Unable to preview the import.");
  }
}

type PreviewSaveResult = BatchCreateResult | { ok: true; batchId: null; transactionIds: [] };

export async function saveImportPreview(userId: string, previewId: string, actor: LedgerActor): Promise<PreviewSaveResult> {
  return transactionWrite(async (tx) => {
    const [preview] = await tx.select().from(importPreview)
      .where(and(eq(importPreview.id, previewId), eq(importPreview.userId, userId)));
    if (!preview) return null;
    if (preview.consumed) return { ok: true as const, batchId: null, transactionIds: [] };
    if (preview.changeCount !== await changeCount(tx, userId)) return { error: "The ledger changed since this preview." };
    const prepared: Prepared[] = [];
    for (const input of preview.transactions as Prepared[]) {
      // Categories can also be changed through existing budget operations.
      const result = await prepareTransaction(tx, userId, input, undefined, true);
      if (!result || "error" in result) return result;
      prepared.push({ ...result.value, importFingerprint: input.importFingerprint });
    }
    const result = prepared.length ? await createBatch(tx, userId, actor, prepared) : { ok: true as const, batchId: null, transactionIds: [] as [] };
    await tx.update(importPreview).set({ consumed: true, transactions: [] }).where(eq(importPreview.id, previewId));
    return result;
  });
}

export async function undoBatch(userId: string, id: string, actor = userActor(userId)): Promise<Result> {
  return transactionWrite(async (tx) => {
    const batch = await findBatch(tx, userId, id);
    if (!batch) return null;
    if (batch.undoneAt) return { error: "This batch has already been undone." };
    if (batch.undoBlocked) return { error: "This batch cannot be undone because its transactions have changed." };
    const rows = await tx.select().from(ledgerTransaction).where(and(eq(ledgerTransaction.userId, userId), eq(ledgerTransaction.batchId, id)));
    for (const row of rows) await removeTransaction(tx, userId, actor, row);
    const [after] = await tx.update(importBatch).set({ undoneAt: new Date() }).where(eq(importBatch.id, id)).returning();
    await appendChange(tx, userId, actor, { entity: "batch", entityId: id, batchId: id, before: batch, after });
    return { ok: true as const };
  });
}

/** Convert only after calculating the exact integer total, including signed remainders. */
function balanceCents(value: bigint): number {
  const cents = Number(value);
  if (!Number.isSafeInteger(cents)) throw new BalanceRangeError("Calculated balance exceeds the supported whole-cent range.");
  return cents;
}

export async function getClearedAccountBalance(userId: string, accountId: string) {
  return readLedger(async (tx) => {
    if (!await findAccount(tx, userId, accountId)) return null;
    const transactions = await tx.select().from(ledgerTransaction).where(and(eq(ledgerTransaction.userId, userId), eq(ledgerTransaction.cleared, true), or(eq(ledgerTransaction.accountId, accountId), eq(ledgerTransaction.otherAccountId, accountId))));
    let total = BigInt(0);
    for (const row of transactions) {
      if (row.accountId === accountId) total += BigInt(row.amountCents);
      if (row.kind === "transfer" && row.otherAccountId === accountId) total -= BigInt(row.amountCents);
    }
    return balanceCents(total);
  });
}

export async function readBalanceDetails(tx: LedgerWriteTransaction, userId: string) {
  const accounts = (await tx.select({
    id: budgetAccount.id,
    userId: budgetAccount.userId,
    name: budgetAccount.name,
    kind: budgetAccount.kind,
    tagId: budgetAccount.tagId,
  }).from(budgetAccount).where(eq(budgetAccount.userId, userId))).sort(compareNames);
  const tags = (await tx.select().from(tag).where(eq(tag.userId, userId))).sort((a, b) =>
    compareNames(a, b) || a.name.localeCompare(b.name, "en-US", { sensitivity: "variant" }) ||
    (a.id < b.id ? -1 : a.id === b.id ? 0 : 1),
  );
  const categories = (await tx.select({ id: envelope.id, name: envelope.name }).from(envelope).where(eq(envelope.userId, userId))).sort(compareNames);
  const links = await tx.select({ envelopeId: categoryTag.envelopeId, tagId: categoryTag.tagId })
    .from(categoryTag).innerJoin(tag, eq(categoryTag.tagId, tag.id)).where(eq(tag.userId, userId));
  const transactions = await tx.select().from(ledgerTransaction).where(eq(ledgerTransaction.userId, userId));
  const lines = await tx.select({ envelopeId: transactionLine.envelopeId, amountCents: transactionLine.amountCents })
    .from(transactionLine).innerJoin(ledgerTransaction, eq(transactionLine.transactionId, ledgerTransaction.id))
    .where(eq(ledgerTransaction.userId, userId));

  const fills = await tx.select({ envelopeId: fillLine.envelopeId, amountCents: fillLine.amountCents })
    .from(fillLine).innerJoin(fill, eq(fillLine.fillId, fill.id)).where(eq(fill.userId, userId));

  const zero = BigInt(0);
  const accountBalances = new Map(accounts.map((account) => [account.id, { balance: zero, cleared: zero }]));
  for (const transaction of transactions) {
    const amount = BigInt(transaction.amountCents);
    const account = accountBalances.get(transaction.accountId);
    if (account) {
      account.balance += amount;
      if (transaction.cleared) account.cleared += amount;
    }
    if (transaction.kind === "transfer" && transaction.otherAccountId !== null) {
      const other = accountBalances.get(transaction.otherAccountId);
      if (other) {
        other.balance -= amount;
        if (transaction.cleared) other.cleared -= amount;
      }
    }
  }

  const categoryBalances = new Map(categories.map((category) => [category.id, zero]));
  for (const line of [...lines, ...fills]) {
    if (line.envelopeId === null) continue;
    const balance = categoryBalances.get(line.envelopeId);
    if (balance !== undefined) categoryBalances.set(line.envelopeId, balance + BigInt(line.amountCents));
  }
  const overall = { accountsCents: zero, envelopesCents: zero };
  const byTag = new Map(tags.map((item) => [item.id, { accountsCents: zero, envelopesCents: zero }]));
  const tagsByEnvelope = new Map<string, string[]>();
  for (const account of accounts) {
    const balance = accountBalances.get(account.id)!.balance;
    overall.accountsCents += balance;
    const totals = account.tagId !== null ? byTag.get(account.tagId) : undefined;
    if (totals) totals.accountsCents += balance;
  }
  for (const category of categories) {
    const balance = categoryBalances.get(category.id)!;
    overall.envelopesCents += balance;
    const linkedIds = new Set(links.filter((link) => link.envelopeId === category.id).map((link) => link.tagId));
    const categoryTags = tags.filter((item) => linkedIds.has(item.id));
    tagsByEnvelope.set(category.id, categoryTags.map((item) => item.id));
    const allocations = splitCents(balance, categoryTags.length);
    categoryTags.forEach((item, index) => {
      byTag.get(item.id)!.envelopesCents += allocations[index];
    });
  }

  const withAvailable = (totals: typeof overall) => ({
    ...totals, availableCents: totals.accountsCents - totals.envelopesCents,
  });
  const overallTotals = withAvailable(overall);
  const tagTotals = tags.map((item) => ({ tagId: item.id, name: item.name, ...withAvailable(byTag.get(item.id)!) }));

  const balances = {
    accounts: accounts.map((account) => {
      const totals = accountBalances.get(account.id)!;
      return { accountId: account.id, balanceCents: balanceCents(totals.balance), clearedBalanceCents: balanceCents(totals.cleared) };
    }),
    categories: categories.map((category) => ({ envelopeId: category.id, balanceCents: balanceCents(categoryBalances.get(category.id)!) })),
    availableCents: balanceCents(overallTotals.availableCents),
    availableByTag: tagTotals.map((item) => ({ tagId: item.tagId, availableCents: balanceCents(item.availableCents) })),
  };
  return { balances, overall: overallTotals, tags: tagTotals, tagsByEnvelope, accounts };
}

export async function getBalances(userId: string) {
  return readLedger(async (tx) => (await readBalanceDetails(tx, userId)).balances);
}


export async function getAccountsView(userId: string) {
  return readLedger(async (tx) => {
    const details = await readBalanceDetails(tx, userId);
    const minimums = await tx.select({ id: budgetAccount.id, minimumBalanceCents: budgetAccount.minimumBalanceCents })
      .from(budgetAccount).where(eq(budgetAccount.userId, userId));
    const byAccount = new Map(minimums.map(row => [row.id, row.minimumBalanceCents]));
    const balances = new Map(details.balances.accounts.map(row => [row.accountId, row]));
    const tags = new Map(details.tags.map((row, index) => [row.tagId, { name: row.name, primary: index === 0 }]));
    return {
      accounts: details.accounts.map(account => ({
        id: account.id,
        name: account.name,
        kind: account.kind,
        tag: account.tagId === null ? null : tags.get(account.tagId) ?? null,
        balanceCents: balances.get(account.id)!.balanceCents,
        clearedBalanceCents: balances.get(account.id)!.clearedBalanceCents,
        minimumBalanceCents: byAccount.get(account.id) ?? null,
      })),
      totalCents: details.overall.accountsCents,
    };
  });
}
export type AccountsViewData = Awaited<ReturnType<typeof getAccountsView>>;
