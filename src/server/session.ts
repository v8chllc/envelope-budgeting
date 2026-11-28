import "server-only";
import { headers } from "next/headers";
import { getAuth } from "./auth";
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
