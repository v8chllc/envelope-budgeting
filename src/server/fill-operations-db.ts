import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { budgetAccount, budgetSetting, envelope, fill, fillLine, ledgerTransaction } from "../db/budget-schema";
import { chicagoToday, validCalendarDate } from "../lib/calendar-date";
import { readOwnedBudgetTree } from "./budget-operations-db";
import { BalanceRangeError, readBalanceDetails, readLedger } from "./ledger-operations-db";
import { appendChange, type LedgerActor, type LedgerWriteTransaction, writeLedger } from "./ledger-write";
import { readCategoryTargets } from "./target-operations-db";

export type FillInput = {
  name: string;
  date: string;
  depositId: string | null;
  lines: { envelopeId: string; amountCents: number }[];
};

async function readFills(tx: LedgerWriteTransaction, userId: string) {
  const headers = await tx.select().from(fill).where(eq(fill.userId, userId)).orderBy(fill.date, fill.id);
  const lines = await tx.select({ fillId: fillLine.fillId, envelopeId: fillLine.envelopeId, amountCents: fillLine.amountCents })
    .from(fillLine).innerJoin(fill, eq(fillLine.fillId, fill.id)).where(eq(fill.userId, userId)).orderBy(fillLine.envelopeId);
  return headers.map((header) => ({ ...header, lines: lines.filter((line) => line.fillId === header.id) }));
}

export async function getFills(userId: string) {
  return readLedger((tx) => readFills(tx, userId));
}

async function readFillsPerMonth(tx: LedgerWriteTransaction, userId: string) {
  const [setting] = await tx.select().from(budgetSetting).where(eq(budgetSetting.userId, userId));
  return { fillsPerMonth: setting?.fillsPerMonth ?? 2 };
}

export async function getFillsPerMonth(userId: string) {
  return readLedger((tx) => readFillsPerMonth(tx, userId));
}

export async function setFillsPerMonth(userId: string, actor: LedgerActor, fillsPerMonth: number) {
  if (!Number.isSafeInteger(fillsPerMonth) || fillsPerMonth < 1) return { error: "Enter a whole number of fills per month, at least 1." };
  return writeLedger(async (tx) => {
    const before = await readFillsPerMonth(tx, userId);
    await tx.insert(budgetSetting).values({ userId, fillsPerMonth }).onConflictDoUpdate({
      target: budgetSetting.userId, set: { fillsPerMonth },
    });
    await appendChange(tx, userId, actor, { entity: "budget_setting", entityId: userId, before, after: { fillsPerMonth } });
    return { ok: true as const };
  });
}

async function writeFill<T>(action: (tx: LedgerWriteTransaction) => Promise<T>) {
  try {
    return await writeLedger(action);
  } catch (error) {
    // The balance reader throws inside the transaction, rolling back all writes.
    if (error instanceof BalanceRangeError) return { error: error.message };
    throw error;
  }
}

export async function saveFill(userId: string, actor: LedgerActor, input: FillInput) {
  if (typeof input?.name !== "string" || !input.name.trim() || input.name.includes("\0")) return { error: "Enter a fill name." };
  if (!validCalendarDate(input.date)) return { error: "Choose a valid date." };
  if (!Array.isArray(input.lines)) return { error: "Enter fill amounts." };
  if (input.depositId !== null && (typeof input.depositId !== "string" || input.depositId.includes("\0"))) return { error: "Choose a valid deposit." };
  const ids = new Set<string>();
  let total = BigInt(0);
  for (const line of input.lines) {
    if (typeof line?.envelopeId !== "string" || line.envelopeId.includes("\0") || ids.has(line.envelopeId)) return { error: "Choose each category once." };
    if (!Number.isSafeInteger(line.amountCents) || line.amountCents < 0) return { error: "Enter nonnegative whole-cent amounts." };
    ids.add(line.envelopeId);
    total += BigInt(line.amountCents);
  }
  if (total === BigInt(0)) return { error: "Enter at least one positive amount." };

  return writeFill(async (tx) => {
    const categories = await tx.select({ id: envelope.id }).from(envelope).where(eq(envelope.userId, userId));
    const owned = new Set(categories.map((category) => category.id));
    if ([...ids].some((id) => !owned.has(id))) return { error: "Category not found." };
    if (input.depositId !== null) {
      const [deposit] = await tx.select().from(ledgerTransaction).where(and(eq(ledgerTransaction.id, input.depositId), eq(ledgerTransaction.userId, userId), eq(ledgerTransaction.kind, "income")));
      const [used] = await tx.select({ id: fill.id }).from(fill).where(eq(fill.depositId, input.depositId));
      if (!deposit || used) return { error: "Deposit is unavailable." };
    }
    const details = await readBalanceDetails(tx, userId);
    if (total > details.overall.availableCents) return { error: "The fill exceeds Available." };
    const header = { id: randomUUID(), userId, name: input.name.trim(), date: input.date, depositId: input.depositId };
    const lines = input.lines.filter((line) => line.amountCents > 0).map((line) => ({ ...line, fillId: header.id }));
    await tx.insert(fill).values(header);
    await tx.insert(fillLine).values(lines);
    // Refuse unrepresentable resulting balances by rolling back the write.
    await readBalanceDetails(tx, userId);
    await appendChange(tx, userId, actor, { entity: "fill", entityId: header.id, before: null, after: { ...header, lines } });
    return { ok: true as const, id: header.id };
  });
}

export async function deleteFill(userId: string, actor: LedgerActor, id: string) {
  if (typeof id !== "string" || id.includes("\0")) return null;
  return writeFill(async (tx) => {
    const before = (await readFills(tx, userId)).find((row) => row.id === id);
    if (!before) return null;
    await tx.delete(fill).where(and(eq(fill.id, id), eq(fill.userId, userId)));
    await readBalanceDetails(tx, userId);
    await appendChange(tx, userId, actor, { entity: "fill", entityId: id, before, after: null });
    return { ok: true as const };
  });
}

export async function getFillView(userId: string, today = chicagoToday()) {
  return readLedger(async (tx) => {
    const tree = await readOwnedBudgetTree(tx, userId);
    const details = await readBalanceDetails(tx, userId);
    const targets = await readCategoryTargets(tx, userId, today);
    const deposits = await tx.select({
      id: ledgerTransaction.id, date: ledgerTransaction.date, payee: ledgerTransaction.payee,
      amountCents: ledgerTransaction.amountCents, accountId: budgetAccount.id, tagId: budgetAccount.tagId,
    }).from(ledgerTransaction).innerJoin(budgetAccount, eq(ledgerTransaction.accountId, budgetAccount.id))
      .leftJoin(fill, eq(fill.depositId, ledgerTransaction.id))
      .where(and(eq(ledgerTransaction.userId, userId), eq(budgetAccount.userId, userId), eq(ledgerTransaction.kind, "income"), isNull(fill.id)))
      .orderBy(ledgerTransaction.date, ledgerTransaction.id);
    return {
      today, ...await readFillsPerMonth(tx, userId), deposits,
      folders: tree.folders,
      envelopes: tree.envelopes.map((item) => ({
        ...item,
        balanceCents: details.balances.categories.find((category) => category.envelopeId === item.id)!.balanceCents,
        tagIds: details.tagsByEnvelope.get(item.id)!,
        targets: targets.find((category) => category.envelopeId === item.id)!.history,
      })),
      accounts: details.accounts,
      tags: details.tags.map(({ tagId, name }) => ({ tagId, name, availableCents: details.balances.availableByTag.find((item) => item.tagId === tagId)!.availableCents })),
      availableCents: details.balances.availableCents,
    };
  });
}

export type FillView = Awaited<ReturnType<typeof getFillView>>;
