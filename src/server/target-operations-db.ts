import "server-only";
import { and, desc, eq, lte, sql } from "drizzle-orm";
import { envelope, envelopeTarget, targetCadences } from "../db/budget-schema";
import { chicagoToday, validCalendarDate } from "../lib/calendar-date";
import { targetProgress } from "../lib/target-progress";
import { getDatabase } from "./database";
import { appendChange, type LedgerActor, type LedgerWriteTransaction, writeLedger } from "./ledger-write";

export type TargetCadence = typeof targetCadences[number];
export type TargetRevision = typeof envelopeTarget.$inferSelect;
export type TargetInput = {
  envelopeId: string;
  effectiveDate: string;
  amountCents: number;
  cadence: TargetCadence;
  dueDate?: string | null;
  startDate?: string | null;
};

async function ownedEnvelope(tx: LedgerWriteTransaction, userId: string, id: string) {
  return (await tx.select({ id: envelope.id }).from(envelope).where(and(eq(envelope.id, id), eq(envelope.userId, userId)))).length > 0;
}

async function logTarget(tx: LedgerWriteTransaction, userId: string, actor: LedgerActor, before: TargetRevision | null, after: TargetRevision | null) {
  const target = (after ?? before)!;
  await appendChange(tx, userId, actor, {
    entity: "envelope_target", entityId: JSON.stringify([target.envelopeId, target.effectiveDate]), before, after,
  });
}

export async function setCategoryTargetRevision(userId: string, actor: LedgerActor, input: TargetInput) {
  if (!input || typeof input.envelopeId !== "string" || !input.envelopeId || input.envelopeId.includes("\0")) return { error: "Choose a valid category." };
  if (!validCalendarDate(input.effectiveDate)) return { error: "Choose a valid effective date." };
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) return { error: "Enter a positive whole number of cents." };
  if (!targetCadences.includes(input.cadence)) return { error: "Choose a valid cadence." };
  if (input.dueDate != null && !validCalendarDate(input.dueDate)) return { error: "Choose a valid due date." };
  if (input.startDate != null && (!validCalendarDate(input.startDate) || input.cadence !== "goal")) return { error: "Only goals can have a valid start date." };

  return writeLedger(async (tx) => {
    if (!await ownedEnvelope(tx, userId, input.envelopeId)) return { error: "Category not found." };
    const [previous] = await tx.select().from(envelopeTarget).where(and(eq(envelopeTarget.envelopeId, input.envelopeId), lte(envelopeTarget.effectiveDate, input.effectiveDate))).orderBy(desc(envelopeTarget.effectiveDate)).limit(1);
    const startDate = input.cadence === "goal" ? input.startDate ?? previous?.startDate ?? chicagoToday() : null;
    if (startDate && input.dueDate && startDate >= input.dueDate) return { error: "Goal start date must precede its due date." };
    const target = {
      envelopeId: input.envelopeId, effectiveDate: input.effectiveDate, amountCents: input.amountCents,
      cadence: input.cadence, dueDate: input.dueDate ?? null, startDate,
    };
    await tx.insert(envelopeTarget).values(target).onConflictDoUpdate({
      target: [envelopeTarget.envelopeId, envelopeTarget.effectiveDate], set: target,
    });
    await logTarget(tx, userId, actor, previous?.effectiveDate === input.effectiveDate ? previous : null, target);
    return { ok: true as const, target };
  });
}

export async function setCategoryTarget(userId: string, actor: LedgerActor, input: TargetInput) {
  const result = await setCategoryTargetRevision(userId, actor, input);
  return "target" in result && result.target ? { ok: true as const } : { error: result.error };
}

export async function removeCategoryTarget(userId: string, actor: LedgerActor, envelopeId: string, effectiveDate: string) {
  if (typeof envelopeId !== "string" || !envelopeId || envelopeId.includes("\0") || !validCalendarDate(effectiveDate)) return { error: "Choose a valid category and effective date." };
  return writeLedger(async (tx) => {
    if (!await ownedEnvelope(tx, userId, envelopeId)) return { error: "Category not found." };
    const [removed] = await tx.delete(envelopeTarget).where(and(eq(envelopeTarget.envelopeId, envelopeId), eq(envelopeTarget.effectiveDate, effectiveDate))).returning();
    if (!removed) return { error: "Target not found." };
    await logTarget(tx, userId, actor, removed, null);
    return { ok: true as const };
  });
}

/** Called inside the category deletion transaction after ownership and use checks. */
export async function deleteEnvelopeTargets(tx: LedgerWriteTransaction, userId: string, envelopeId: string, actor: LedgerActor) {
  const removed = await tx.delete(envelopeTarget).where(eq(envelopeTarget.envelopeId, envelopeId)).returning();
  for (const target of removed) await logTarget(tx, userId, actor, target, null);
}

/** All dated revisions grouped by the caller's own categories, in effective date order. */
export async function readCategoryTargets(tx: LedgerWriteTransaction, userId: string, asOf: string, envelopeId?: string) {
  const rows = await tx.select({ envelopeId: envelope.id, revision: envelopeTarget })
    .from(envelope).leftJoin(envelopeTarget, eq(envelopeTarget.envelopeId, envelope.id))
    .where(and(eq(envelope.userId, userId), envelopeId === undefined ? undefined : eq(envelope.id, envelopeId)))
    .orderBy(envelope.id, envelopeTarget.effectiveDate);
  const categories = new Map<string, TargetRevision[]>();
  for (const row of rows) {
    if (!categories.has(row.envelopeId)) categories.set(row.envelopeId, []);
    if (row.revision) categories.get(row.envelopeId)!.push(row.revision);
  }
  return [...categories].map(([envelopeId, history]) => {
    const revision = history.filter((row) => row.effectiveDate <= asOf).at(-1);
    return { envelopeId, history, target: revision ? { ...revision, progress: targetProgress(revision, asOf) } : null };
  });
}

export async function getCategoryTargets(userId: string, asOf = chicagoToday(), envelopeId?: string) {
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    return { asOf, categories: await readCategoryTargets(tx, userId, asOf, envelopeId) };
  });
}
