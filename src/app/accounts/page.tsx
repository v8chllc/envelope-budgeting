import { redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getAccountsView } from "@/server/ledger-operations";
import { TopBar } from "../top-bar";
import { AccountsView } from "./accounts-view";

export default async function AccountsPage() {
  await getPageAccess();
  const data = await getAccountsView();
  if (!data) redirect("/sign-in");
  return <><TopBar accounts /><AccountsView data={data} /></>;
}
