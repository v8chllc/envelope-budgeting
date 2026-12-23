import { notFound, redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getReconcile } from "@/server/run-operations";
import { TopBar } from "../../../top-bar";
import { Reconcile } from "./reconcile-view";

export default async function ReconcilePage({ params }: { params: Promise<{ id: string }> }) {
  await getPageAccess();
  const { id } = await params;
  const snapshot = await getReconcile(id);
  if (!snapshot) redirect("/sign-in");
  if (snapshot.kind === "not_found") notFound();
  if (snapshot.kind === "no_run") redirect(`/cards/${encodeURIComponent(id)}/upload`);
  return <><TopBar /><Reconcile key={snapshot.run.id} card={snapshot.card} run={snapshot.run} rows={snapshot.rows} /></>;
}
