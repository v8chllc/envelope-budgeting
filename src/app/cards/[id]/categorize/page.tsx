import { notFound, redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getCategorize } from "@/server/run-operations";
import { TopBar } from "../../../top-bar";
import { Categorize } from "./categorize-view";

export default async function CategorizePage({ params }: { params: Promise<{ id: string }> }) {
  await getPageAccess();
  const { id } = await params;
  const snapshot = await getCategorize(id);
  if (!snapshot) redirect("/sign-in");
  if (snapshot.kind === "not_found") notFound();
  if (snapshot.kind === "no_run") redirect(`/cards/${encodeURIComponent(id)}/upload`);
  if (snapshot.run.step === "Reconcile") redirect(`/cards/${encodeURIComponent(id)}/reconcile`);
  return <><TopBar /><Categorize key={snapshot.run.id} card={snapshot.card} rows={snapshot.rows} categories={snapshot.categories} /></>;
}
