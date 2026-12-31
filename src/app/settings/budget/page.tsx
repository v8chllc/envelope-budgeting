import { getPageAccess } from "@/server/page-access";
import { getFillsPerMonth } from "@/server/fill-operations-db";
import { SettingsFrame } from "../settings-frame";
import { BudgetSettings } from "./budget-settings";

export default async function BudgetSettingsPage() {
  const { session, owner } = await getPageAccess();
  const { fillsPerMonth } = await getFillsPerMonth(session.user.id);
  return <SettingsFrame owner={owner} tab="budget"><BudgetSettings fillsPerMonth={fillsPerMonth} /></SettingsFrame>;
}
