import { redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getCards } from "@/server/budget-operations";
import { SettingsFrame } from "../settings-frame";
import { Cards } from "./cards-view";

export default async function CardsPage() {
  const { owner } = await getPageAccess();
  const cards = await getCards();
  if (!cards) redirect("/sign-in");
  return <SettingsFrame owner={owner} tab="cards"><Cards cards={cards} /></SettingsFrame>;
}
