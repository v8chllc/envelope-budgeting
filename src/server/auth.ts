import "server-only";

import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";

import { createAuthOptions } from "./auth-options";
import { getDatabase } from "./database";
import { getServerConfig } from "./env";
import { logFailure } from "./failure-logger";
import { createMailDelivery } from "./mail-delivery";

function createAuth(readOnlySession = false) {
  const config = getServerConfig();
  const options = createAuthOptions(config, getDatabase(), createMailDelivery(config), logFailure);
  return betterAuth({ ...options, session: { ...options.session, deferSessionRefresh: readOnlySession }, plugins: [...options.plugins, nextCookies()] });
}

let auth: ReturnType<typeof createAuth> | undefined;

/** Database-backed Better Auth instance shared by routes and server operations. */
export function getAuth(): ReturnType<typeof createAuth> {
  return auth ??= createAuth();
}

let settingsAuth: ReturnType<typeof createAuth> | undefined;

/** Settings lookups do not refresh or delete sessions. */
export function getSettingsAuth(): ReturnType<typeof createAuth> {
  return settingsAuth ??= createAuth(true);
}
