import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/session";
import { getCards } from "@/server/budget-operations";
import { SettingsFrame } from "../settings-frame";
import { Cards } from "./cards-view";

export default async function CardsPage() {
  if (!await getCurrentSession()) redirect("/sign-in");
  const cards = await getCards();
  if (!cards) redirect("/sign-in");
  return <SettingsFrame tab="cards"><Cards cards={cards} /></SettingsFrame>;
}
