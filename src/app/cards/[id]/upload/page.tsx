import { notFound, redirect } from "next/navigation";
import { getPageAccess } from "@/server/page-access";
import { getCards } from "@/server/budget-operations";
import { TopBar } from "../../../top-bar";
import { Upload } from "./upload-view";

export default async function UploadPage({ params }: { params: Promise<{ id: string }> }) {
  await getPageAccess();
  const cards = await getCards();
  if (!cards) redirect("/sign-in");
  const { id } = await params;
  const card = cards.find((item) => item.id === id);
  if (!card) notFound();
  return <><TopBar /><Upload key={card.id} card={card} cards={cards} /></>;
}
