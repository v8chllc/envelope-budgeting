import { redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getBudgetTree } from "@/server/budget-operations";
import { SettingsFrame } from "../settings-frame";
import { Categories } from "./categories-view";

export default async function CategoriesPage() {
  const { owner } = await getPageAccess();
  const tree = await getBudgetTree();
  if (!tree) redirect("/sign-in");
  return <SettingsFrame owner={owner} tab="categories"><Categories {...tree} /></SettingsFrame>;
}
