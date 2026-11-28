import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/session";

export default async function SettingsPage() {
  if (!await getCurrentSession()) redirect("/sign-in");
  redirect("/settings/categories");
}
