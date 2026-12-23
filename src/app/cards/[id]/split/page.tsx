import { notFound, redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getSplit } from "@/server/run-operations";
import { TopBar } from "../../../top-bar";
import { Split } from "./split-view";

export default async function SplitPage({ params }: { params: Promise<{ id: string }> }) {
  await getPageAccess();
  const { id } = await params;
  const snapshot = await getSplit(id);
  if (!snapshot) redirect("/sign-in");
  if (snapshot.kind === "not_found") notFound();
  if (snapshot.kind === "no_run") redirect(`/cards/${encodeURIComponent(id)}/upload`);
  if (snapshot.run.step === "Reconcile") redirect(`/cards/${encodeURIComponent(id)}/reconcile`);
  if (snapshot.run.step === "Categorize") redirect(`/cards/${encodeURIComponent(id)}/categorize`);
  return <><TopBar /><Split key={snapshot.run.id} card={snapshot.card} run={snapshot.run} categories={snapshot.categories} totalCents={snapshot.totalCents} inLedgerRange={snapshot.inLedgerRange} paymentOptions={snapshot.paymentOptions} payment={snapshot.payment} /></>;
}
