import { getPageAccess } from "@/server/page-access";
import { getFillView } from "@/server/fill-operations-db";
import { TopBar } from "../top-bar";
import { FillScreen } from "./fill-screen";

export default async function FillPage() {
  const { session } = await getPageAccess();
  const view = await getFillView(session.user.id);
  return <><TopBar budget /><FillScreen view={view} /></>;
}
