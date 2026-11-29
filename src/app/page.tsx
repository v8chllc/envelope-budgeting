import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/session";
import { getCardsHome } from "@/server/run-operations";
import { TopBar } from "./top-bar";
import { CardsHome } from "./cards-home";

export default async function HomePage() {
  if (!await getCurrentSession()) redirect("/sign-in");
  const cards = await getCardsHome();
  if (!cards) redirect("/sign-in");
  return <><TopBar /><CardsHome cards={cards} /></>;
}
