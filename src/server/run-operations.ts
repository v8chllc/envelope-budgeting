"use server";

import "server-only";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { card, run, runRow } from "../db/budget-schema";
import { compareNames } from "../lib/budget-tree";
import { amex } from "../lib/transformers/amex";
import { chase } from "../lib/transformers/chase";
import { parseCents, type TransformResult } from "../lib/transformers/shared";
import { getDatabase } from "./database";
import { getSettingsSession } from "./session";

export type LoadError = Exclude<TransformResult, { kind: "rows" }> | { kind: "balance_error" } | { kind: "missing_card" };
export type LoadResult = { ok: true } | { error: LoadError } | null;
export type RunStep = "Reconcile" | "Categorize" | "Split ready" | "Done";

export async function loadRun(cardId: string, formData: FormData): Promise<LoadResult> {
  if (!await getSettingsSession()) return null;
  if (typeof cardId !== "string" || !(formData instanceof FormData)) return null;
  const balance = formData.get("balance");
  const balanceCents = typeof balance === "string" ? parseCents(balance) : null;
  if (balanceCents === null) return { error: { kind: "balance_error" } };
  const file = formData.get("file");
  if (!(file instanceof File)) return { error: { kind: "columns_mismatch" } };
  // Neither file names nor unneeded CSV columns enter the persistence boundary.
  const csv = await file.text();
  try {
    return await getDatabase().transaction(async (tx) => {
      // Share the Settings lock so format changes, card deletion and replacement
      // observe one another's committed state before resolving the card.
      await tx.execute(sql`select pg_advisory_xact_lock(169883, 2)`);
      const [selectedCard] = await tx.select().from(card).where(eq(card.id, cardId));
      if (!selectedCard) return { error: { kind: "missing_card" } };
      const converted = selectedCard.format === "amex" ? amex(csv) : chase(csv);
      if (converted.kind !== "rows") return { error: converted };
      await tx.delete(run).where(eq(run.cardId, cardId));
      const runId = randomUUID();
      await tx.insert(run).values({ id: runId, cardId, balanceCents });
      for (const row of converted.rows) {
        await tx.insert(runRow).values({ id: randomUUID(), runId, ...row, open: false });
      }
      return { ok: true };
    });
  } catch {
    throw new Error("Unable to load this export.");
  }
}

export async function getCardsHome() {
  if (!await getSettingsSession()) return null;
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`set transaction isolation level repeatable read, read only`);
    const cards = (await tx.select().from(card)).sort(compareNames);
    const runs = await tx.select().from(run);
    const rows = await tx.select().from(runRow);
    return cards.map((selectedCard) => {
      const latest = runs.find((item) => item.cardId === selectedCard.id);
      if (!latest) return { ...selectedCard, run: null };
      const openRows = rows.filter((row) => row.runId === latest.id && row.open);
      const openTotalCents = openRows.reduce((total, row) => total + row.amountCents, 0);
      const differenceCents = latest.balanceCents - openTotalCents;
      const step: RunStep = differenceCents !== 0 ? "Reconcile"
        : openRows.some((row) => row.envelopeId === null) ? "Categorize"
        : latest.doneAt ? "Done" : "Split ready";
      return { ...selectedCard, run: { ...latest, openTotalCents, differenceCents, step } };
    });
  });
}
