import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { envelope, folder, payeeMapping, transactionNote } from "../db/budget-schema";
import { budgetTree, envelopePath } from "../lib/budget-tree";
import { normalizeMatchText } from "../lib/category-matching";
import { parseCents } from "../lib/transformers/shared";
import { getDatabase } from "./database";

type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>["transaction"]>[0]>[0];
export type Result = { ok: true } | { error: string } | null;
export type MappingInput = { text: string; envelopeId: string };
export type NoteInput = MappingInput & { amount: string; date: string };

async function categoryOptions(tx: Transaction, userId: string) {
  const folders = await tx.select().from(folder).where(eq(folder.userId, userId));
  const envelopes = await tx.select().from(envelope).where(eq(envelope.userId, userId));
  const byId = new Map(envelopes.map((item) => [item.id, item]));
  return budgetTree(folders, envelopes).filter((row) => row.kind === "envelope")
    .map((row) => ({ id: row.id, path: envelopePath(byId.get(row.id)!, folders) }));
}

export async function getMappings(userId: string) {
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    return { rows: await tx.select({ id: payeeMapping.id, text: payeeMapping.text, envelopeId: payeeMapping.envelopeId }).from(payeeMapping).where(eq(payeeMapping.userId, userId)), categories: await categoryOptions(tx, userId) };
  });
}

export async function getNotes(userId: string) {
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    return { rows: await tx.select({ id: transactionNote.id, text: transactionNote.text, envelopeId: transactionNote.envelopeId, amountCents: transactionNote.amountCents, date: transactionNote.date }).from(transactionNote).where(eq(transactionNote.userId, userId)), categories: await categoryOptions(tx, userId) };
  });
}

async function mutate(action: (tx: Transaction) => Promise<Result>): Promise<Result> {
  try {
    return await getDatabase().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(169883, 2)`);
      return action(tx);
    });
  } catch {
    throw new Error("Unable to update settings.");
  }
}

function validText(text: unknown): text is string {
  return typeof text === "string" && normalizeMatchText(text) !== "" && !text.includes("\0");
}

function validDate(date: unknown): date is string {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith("0000-")) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date;
}

async function categoryExists(tx: Transaction, userId: string, id: unknown) {
  return typeof id === "string" && (await tx.select({ id: envelope.id }).from(envelope).where(and(eq(envelope.id, id), eq(envelope.userId, userId)))).length > 0;
}

export async function editMapping(userId: string, id: string, input: MappingInput): Promise<Result> {
  return mutate(async (tx) => {
    if (!validText(input?.text)) return { error: "Enter match text." };
    if (!await categoryExists(tx, userId, input?.envelopeId)) return { error: "Choose a category." };
    if (typeof id !== "string") return null;
    const mappings = await tx.select().from(payeeMapping).where(eq(payeeMapping.userId, userId));
    if (!mappings.some((row) => row.id === id)) return null;
    if (mappings.some((row) => row.id !== id && normalizeMatchText(row.text) === normalizeMatchText(input.text))) {
      return { error: "Another mapping already uses this match text. Nothing was saved." };
    }
    await tx.update(payeeMapping).set({ text: input.text, envelopeId: input.envelopeId }).where(and(eq(payeeMapping.id, id), eq(payeeMapping.userId, userId)));
    return { ok: true };
  });
}

export async function deleteMapping(userId: string, id: string): Promise<Result> {
  return mutate(async (tx) => {
    if (typeof id !== "string") return null;
    const deleted = await tx.delete(payeeMapping).where(and(eq(payeeMapping.id, id), eq(payeeMapping.userId, userId))).returning({ id: payeeMapping.id });
    return deleted.length ? { ok: true } : null;
  });
}

async function writeNote(userId: string, input: NoteInput, mode: "add" | "edit", id?: string): Promise<Result> {
  return mutate(async (tx) => {
    if (!validText(input?.text)) return { error: "Enter payee text." };
    const amountCents = typeof input?.amount === "string" ? parseCents(input.amount) : null;
    if (amountCents === null) return { error: "Enter a valid amount, such as 12.50 or -12.50." };
    if (!validDate(input?.date)) return { error: "Enter a valid calendar date." };
    if (!await categoryExists(tx, userId, input?.envelopeId)) return { error: "Choose a category." };
    const values = { text: input.text, envelopeId: input.envelopeId, amountCents, date: input.date };
    if (mode === "edit") {
      if (typeof id !== "string") return null;
      const changed = await tx.update(transactionNote).set(values).where(and(eq(transactionNote.id, id), eq(transactionNote.userId, userId))).returning({ id: transactionNote.id });
      if (!changed.length) return null;
    } else {
      await tx.insert(transactionNote).values({ id: randomUUID(), userId, ...values });
    }
    return { ok: true };
  });
}

export async function addNote(userId: string, input: NoteInput): Promise<Result> { return writeNote(userId, input, "add"); }
export async function editNote(userId: string, id: string, input: NoteInput): Promise<Result> { return writeNote(userId, input, "edit", id); }

export async function deleteNote(userId: string, id: string): Promise<Result> {
  return mutate(async (tx) => {
    if (typeof id !== "string") return null;
    const deleted = await tx.delete(transactionNote).where(and(eq(transactionNote.id, id), eq(transactionNote.userId, userId))).returning({ id: transactionNote.id });
    return deleted.length ? { ok: true } : null;
  });
}
