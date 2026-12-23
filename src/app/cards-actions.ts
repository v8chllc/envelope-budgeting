"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { resetRun } from "@/server/run-operations";

export async function submitReset(cardId: string, expectedRunId: string) {
  const result = await resetRun(cardId, expectedRunId);
  if (!result) redirect("/sign-in");
  if ("error" in result) return result;
  revalidatePath("/cards");
  return result;
}
