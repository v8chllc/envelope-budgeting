import { redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getAccounts, getTags } from "@/server/ledger-operations";
import { SettingsFrame } from "../settings-frame";
import { AccountsSettings } from "./accounts-settings";

export default async function AccountsSettingsPage() {
  const { owner } = await getPageAccess();
  const [accounts, tags] = await Promise.all([getAccounts(), getTags()]);
  if (!accounts || !tags) redirect("/sign-in");
  return <SettingsFrame tab="accounts" owner={owner}><AccountsSettings accounts={accounts} tags={tags} /></SettingsFrame>;
}
