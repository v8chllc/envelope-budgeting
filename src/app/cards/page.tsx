import { redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getCardsHome } from "@/server/run-operations";
import { TopBar } from "../top-bar";
import { CardsHome } from "../cards-home";

export default async function CardsPage() {
  await getPageAccess();
  const cards = await getCardsHome();
  if (!cards) redirect("/sign-in");
  return <><TopBar cards /><CardsHome cards={cards} /></>;
}
