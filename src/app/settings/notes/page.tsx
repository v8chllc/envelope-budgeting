import { redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getNotes } from "@/server/category-rules";
import { SettingsFrame } from "../settings-frame";
import { SavedRules } from "../saved-rules-view";

export default async function NotesPage() {
  const { owner } = await getPageAccess();
  const snapshot = await getNotes();
  if (!snapshot) redirect("/sign-in");
  return <SettingsFrame owner={owner} tab="notes"><SavedRules kind="notes" {...snapshot} /></SettingsFrame>;
}
