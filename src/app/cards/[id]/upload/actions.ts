"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { loadRun } from "@/server/run-operations";

export async function submitUpload(cardId: string, formData: FormData) {
  const result = await loadRun(cardId, formData);
  if (!result) redirect("/sign-in");
  if ("error" in result) return result.error;
  revalidatePath("/cards");
  const reconcilePath = `/cards/${encodeURIComponent(cardId)}/reconcile`;
  revalidatePath(reconcilePath);
  redirect(reconcilePath);
}
