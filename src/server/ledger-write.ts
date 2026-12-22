import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { changeLog } from "../db/budget-schema";
import { getDatabase } from "./database";

export type LedgerWriteTransaction = Parameters<Parameters<ReturnType<typeof getDatabase>["transaction"]>[0]>[0];
export type LedgerActor = { kind: typeof changeLog.$inferInsert.actorKind; id: string };

/** Inspect only the constraint identity, never the exception's query parameters. */
export function uniqueConstraint(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return;
  if ("code" in error && error.code === "23505" && "constraint" in error && typeof error.constraint === "string") return error.constraint;
  if ("cause" in error) return uniqueConstraint(error.cause);
}

export async function lockBudgetWrites(tx: LedgerWriteTransaction) {
  await tx.execute(sql`select pg_advisory_xact_lock(169883, 2)`);
}

export async function writeLedger<T>(action: (tx: LedgerWriteTransaction) => Promise<T>): Promise<T> {
  return getDatabase().transaction(async (tx) => {
    await lockBudgetWrites(tx);
    return action(tx);
  });
}

export async function appendChange(
  tx: LedgerWriteTransaction,
  userId: string,
  actor: LedgerActor,
  entry: Pick<typeof changeLog.$inferInsert, "entity" | "entityId" | "batchId" | "before" | "after">,
) {
  await tx.insert(changeLog).values({
    id: randomUUID(),
    userId,
    actorKind: actor.kind,
    actorId: actor.id,
    ...entry,
  });
}
