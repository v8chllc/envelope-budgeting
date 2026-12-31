import { getPageAccess } from "@/server/page-access";
import { SettingsFrame } from "../settings-frame";
import { ClaudeSettings } from "./claude-settings";

export default async function ClaudePage() {
  const { key, owner } = await getPageAccess();
  return <SettingsFrame owner={owner} tab="claude"><ClaudeSettings initialDates={key} /></SettingsFrame>;
}
