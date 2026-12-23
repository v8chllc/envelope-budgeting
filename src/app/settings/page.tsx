import { redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";

export default async function SettingsPage() {
  await getPageAccess();
  redirect("/settings/categories");
}
