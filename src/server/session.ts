import "server-only";
import { headers } from "next/headers";
import { getAuth, getSettingsAuth } from "./auth";
import { isAllowedEmail } from "./config";
import { getServerConfig } from "./env";

/** All pages use a server-validated session and the current allowlist. */
export async function getCurrentSession() {
  // Resolve the request boundary before initializing runtime-only services.
  const requestHeaders = await headers();
  const session = await getAuth().api.getSession({ headers: requestHeaders });
  if (!session || !isAllowedEmail(getServerConfig(), session.user.email)) return null;
  return session;
}

/** Read a session without extending or deleting it during Settings operations. */
export async function getSettingsSession() {
  const requestHeaders = await headers();
  const session = await getSettingsAuth().api.getSession({ headers: requestHeaders, query: { disableRefresh: true } });
  if (!session || !isAllowedEmail(getServerConfig(), session.user.email)) return null;
  return session;
}
