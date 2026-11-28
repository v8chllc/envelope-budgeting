import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/session";
import { getBudgetTree } from "@/server/budget-operations";
import { SettingsFrame } from "../settings-frame";
import { Categories } from "./categories-view";

export default async function CategoriesPage() {
  if (!await getCurrentSession()) redirect("/sign-in");
  const tree = await getBudgetTree();
  if (!tree) redirect("/sign-in");
  return <SettingsFrame tab="categories"><Categories {...tree} /></SettingsFrame>;
}
