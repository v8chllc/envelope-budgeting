import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/session";
import { getNotes } from "@/server/category-rules";
import { SettingsFrame } from "../settings-frame";
import { SavedRules } from "../saved-rules-view";

export default async function NotesPage() {
  if (!await getCurrentSession()) redirect("/sign-in");
  const snapshot = await getNotes();
  if (!snapshot) redirect("/sign-in");
  return <SettingsFrame tab="notes"><SavedRules kind="notes" {...snapshot} /></SettingsFrame>;
}
