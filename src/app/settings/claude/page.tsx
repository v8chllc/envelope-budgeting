import { getPageAccess } from "@/server/page-access";
import { SettingsFrame } from "../settings-frame";
import { ClaudeSettings } from "./claude-settings";

export default async function ClaudePage() {
  const { key } = await getPageAccess();
  return <SettingsFrame tab="claude"><ClaudeSettings initialDates={key} /></SettingsFrame>;
}
