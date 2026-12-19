import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/session";
import { getMappings } from "@/server/category-rules";
import { SettingsFrame } from "../settings-frame";
import { SavedRules } from "../saved-rules-view";

export default async function MappingsPage() {
  if (!await getCurrentSession()) redirect("/sign-in");
  const snapshot = await getMappings();
  if (!snapshot) redirect("/sign-in");
  return <SettingsFrame tab="mappings"><SavedRules kind="mappings" {...snapshot} /></SettingsFrame>;
}
