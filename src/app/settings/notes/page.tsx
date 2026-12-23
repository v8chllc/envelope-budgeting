import { redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getNotes } from "@/server/category-rules";
import { SettingsFrame } from "../settings-frame";
import { SavedRules } from "../saved-rules-view";

export default async function NotesPage() {
  await getPageAccess();
  const snapshot = await getNotes();
  if (!snapshot) redirect("/sign-in");
  return <SettingsFrame tab="notes"><SavedRules kind="notes" {...snapshot} /></SettingsFrame>;
}
