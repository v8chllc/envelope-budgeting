import { getPageAccess } from "@/server/page-access";
import { getBudgetView } from "@/server/budget-view-db";
import { BudgetScreen } from "./budget-screen";
import { TopBar } from "./top-bar";

export default async function HomePage() {
  const { session } = await getPageAccess();
  const budget = await getBudgetView(session.user.id);
  return <><TopBar budget /><BudgetScreen budget={budget} /></>;
}
