import { notFound } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getManagedUsers } from "@/server/user-management";
import { SettingsFrame } from "../settings-frame";
import { UsersView } from "./users-view";

export default async function UsersPage() {
  await getPageAccess("owner");
  const users = await getManagedUsers();
  if (!users) notFound();
  return <SettingsFrame tab="users" owner><UsersView initialUsers={users} /></SettingsFrame>;
}
