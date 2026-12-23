"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { markRunDone } from "@/server/run-operations";

export async function submitMarkEntered(cardId: string, expectedRunId: string) {
  const result = await markRunDone(cardId, expectedRunId);
  if (!result) redirect("/sign-in");
  if ("error" in result) return result.error;
  revalidatePath("/cards");
  revalidatePath(`/cards/${encodeURIComponent(cardId)}/split`);
  redirect("/cards");
}
