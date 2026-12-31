import "server-only";
import { headers } from "next/headers";
import { getAuth, getSettingsAuth } from "./auth";
import { canUseSession } from "./user-access";
import { getDatabase } from "./database";
import { getServerConfig } from "./env";

/** All pages use a server-validated session and the current access grant. */
export async function getCurrentSession() {
  // Resolve the request boundary before initializing runtime-only services.
  const requestHeaders = await headers();
  const session = await getAuth().api.getSession({ headers: requestHeaders });
  if (!session || !await canUseSession(getServerConfig(), getDatabase(), session.user.email, session.session.accessGeneration)) return null;
  return session;
}

/** Read a session without extending or deleting it during Settings operations. */
export async function getSettingsSession() {
  const requestHeaders = await headers();
  const session = await getSettingsAuth().api.getSession({ headers: requestHeaders, query: { disableRefresh: true } });
  if (!session || !await canUseSession(getServerConfig(), getDatabase(), session.user.email, session.session.accessGeneration)) return null;
  return session;
}
