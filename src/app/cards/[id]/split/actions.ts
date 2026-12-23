"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { markRunDone, recordPayment } from "@/server/run-operations";

import type { PaymentSelection } from "@/server/run-operations-db";

export async function submitMarkEntered(cardId: string, expectedRunId: string) {
  const result = await markRunDone(cardId, expectedRunId);
  if (!result) redirect("/sign-in");
  if ("error" in result) return result.error;
  revalidatePath("/cards");
  revalidatePath(`/cards/${encodeURIComponent(cardId)}/split`);
  redirect("/cards");
}

export async function submitRecordPayment(cardId: string, expectedRunId: string, selection: PaymentSelection) {
  const result = await recordPayment(cardId, expectedRunId, selection);
  if (!result) return { error: "Unable to record this payment. Check the selected account and tag and try again." };
  if ("error" in result) return result;
  revalidatePath(`/cards/${encodeURIComponent(cardId)}/split`);
  revalidatePath("/transactions");
  revalidatePath("/");
  return result;
}
