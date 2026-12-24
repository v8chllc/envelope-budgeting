"use server";

import "server-only";
import { getSettingsSession } from "./session";
import { saveFill, setFillsPerMonth, type FillInput } from "./fill-operations-db";
import { setCategoryTargetRevision, type TargetInput } from "./target-operations-db";

export async function saveFillAction(input: FillInput) {
  const session = await getSettingsSession();
  if (!session) return null;
  try {
    return await saveFill(session.user.id, { kind: "user", id: session.user.id }, input);
  } catch {
    return { error: "Unable to save fill. Try again." };
  }
}

export async function saveFillTargetAction(input: TargetInput) {
  const session = await getSettingsSession();
  if (!session) return null;
  try {
    return await setCategoryTargetRevision(session.user.id, { kind: "user", id: session.user.id }, input);
  } catch {
    return { error: "Unable to save target. Try again." };
  }
}

export async function saveFillsPerMonthAction(fillsPerMonth: number) {
  const session = await getSettingsSession();
  if (!session) return null;
  try {
    return await setFillsPerMonth(session.user.id, { kind: "user", id: session.user.id }, fillsPerMonth);
  } catch {
    return { error: "Unable to save fills per month. Try again." };
  }
}
