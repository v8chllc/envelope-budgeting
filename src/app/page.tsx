import { redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getCardsHome } from "@/server/run-operations";
import { TopBar } from "./top-bar";
import { CardsHome } from "./cards-home";

export default async function HomePage() {
  await getPageAccess();
  const cards = await getCardsHome();
  if (!cards) redirect("/sign-in");
  return <><TopBar /><CardsHome cards={cards} /></>;
}
