import { getPageAccess } from "@/server/page-access";
import { TopBar } from "../top-bar";
import { Onboarding } from "./onboarding-view";

export default async function OnboardingPage() {
  await getPageAccess("onboarding");
  return <><TopBar onboarding /><Onboarding /></>;
}
