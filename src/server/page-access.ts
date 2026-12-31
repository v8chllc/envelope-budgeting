import "server-only";
import { notFound, redirect } from "next/navigation";
import { getCurrentSession } from "./session";
import { getMcpKeyMetadata } from "./mcp-keys-db";
import { isOwnerEmail } from "./config";
import { getServerConfig } from "./env";

type PageAccess = {
  session: NonNullable<Awaited<ReturnType<typeof getCurrentSession>>>;
  owner: boolean;
  key: Awaited<ReturnType<typeof getMcpKeyMetadata>>;
};

/** The access decision for every application page, before reading page data. */
export async function getPageAccess(page: "sign-in"): Promise<null>;
export async function getPageAccess(page?: "protected" | "owner"): Promise<PageAccess & { key: NonNullable<PageAccess["key"]> }>;
export async function getPageAccess(page: "onboarding"): Promise<PageAccess>;
export async function getPageAccess(page: "sign-in" | "protected" | "onboarding" | "owner" = "protected"): Promise<PageAccess | null> {
  const session = await getCurrentSession();
  if (!session) {
    if (page === "sign-in") return null;
    redirect("/sign-in");
  }
  const owner = isOwnerEmail(getServerConfig(), session.user.email);
  if (page === "owner" && !owner) notFound();
  const key = await getMcpKeyMetadata(session.user.id);
  if (page === "sign-in") redirect(key ? "/" : "/onboarding");
  if (page === "onboarding" && key) redirect("/");
  if ((page === "protected" || page === "owner") && !key) redirect("/onboarding");
  return { session, key, owner };
}
