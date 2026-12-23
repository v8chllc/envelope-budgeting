import { redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getCards } from "@/server/budget-operations";
import { SettingsFrame } from "../settings-frame";
import { Cards } from "./cards-view";

export default async function CardsPage() {
  await getPageAccess();
  const cards = await getCards();
  if (!cards) redirect("/sign-in");
  return <SettingsFrame tab="cards"><Cards cards={cards} /></SettingsFrame>;
}
