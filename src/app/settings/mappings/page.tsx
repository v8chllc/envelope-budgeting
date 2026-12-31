import { redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getMappings } from "@/server/category-rules";
import { SettingsFrame } from "../settings-frame";
import { SavedRules } from "../saved-rules-view";

export default async function MappingsPage() {
  const { owner } = await getPageAccess();
  const snapshot = await getMappings();
  if (!snapshot) redirect("/sign-in");
  return <SettingsFrame owner={owner} tab="mappings"><SavedRules kind="mappings" {...snapshot} /></SettingsFrame>;
}
