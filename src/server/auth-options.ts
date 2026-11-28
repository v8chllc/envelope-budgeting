import { createHash, randomBytes, randomUUID } from "node:crypto";

import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { APIError, isAPIError } from "better-auth/api";
import { magicLink } from "better-auth/plugins";
import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import * as schema from "../db/schema";
import { isAllowedEmail, type ServerConfig } from "./config";
import type { FailureLogger } from "./failure-logger";

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

/** Keep disallowed addresses indistinguishable at the delivery boundary. */
export function guardedMagicLinkSender(
  config: ServerConfig,
  deliver: (email: string, url: string) => Promise<void>,
  revoke: (token: string) => Promise<void>,
  activate: (pending: string, delivered: string) => Promise<void>,
  logFailure?: FailureLogger,
) {
  return async ({ email, url, token }: { email: string; url: string; token: string }) => {
    if (!isAllowedEmail(config, email)) return;
    const delivered = randomBytes(32).toString("base64url");
    const deliveryUrl = new URL(url);
    deliveryUrl.searchParams.set("token", delivered);
    try {
      await deliver(email, deliveryUrl.toString());
      await activate(token, delivered);
    } catch {
      logFailure?.({ severity: "error", event: "authentication_delivery_failure", errorCode: "AUTH_DELIVERY_FAILED" });
      await revoke(token);
      throw new Error("Magic-link delivery failed");
    }
  };
}

/** Better Auth's complete database-backed policy, with delivery injected for tests. */
export function createAuthOptions(
  config: ServerConfig,
  database: NodePgDatabase<typeof schema>,
  deliver: (email: string, url: string) => Promise<void>,
  logFailure?: FailureLogger,
) {
  return {
    baseURL: config.BETTER_AUTH_URL,
    secret: config.BETTER_AUTH_SECRET,
    database: drizzleAdapter(database, { provider: "pg", schema }),
    telemetry: { enabled: false },
    logger: { disabled: true },
    onAPIError: { onError: (error: unknown) => {
      if (!isAPIError(error)) throw new APIError("INTERNAL_SERVER_ERROR", { message: "Authentication failed" });
    } },
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
    rateLimit: { enabled: true, storage: "database" as const, customStorage: {
      consume: async (key: string, rule: { window: number; max: number }) => {
        const now = Date.now();
        const expired = sql`${schema.rateLimit.lastRequest} <= ${now - rule.window * 1000}`;
        const [row] = await database.insert(schema.rateLimit).values({ id: randomUUID(), key, count: 1, lastRequest: now })
          .onConflictDoUpdate({ target: schema.rateLimit.key, set: {
            count: sql`case when ${expired} then 1 else ${schema.rateLimit.count} + 1 end`,
            lastRequest: sql`case when ${expired} then ${now} else ${schema.rateLimit.lastRequest} end`,
          } }).returning();
        return { allowed: row.count <= rule.max, retryAfter: row.count <= rule.max ? null : Math.max(1, Math.ceil((row.lastRequest + rule.window * 1000 - now) / 1000)) };
      },
    } },
    databaseHooks: {
      session: {
        create: {
          before: async (session: { userId: string }) => {
            const [user] = await database.select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, session.userId));
            if (!user || !isAllowedEmail(config, user.email)) {
              throw new APIError("FORBIDDEN", { message: "Unable to complete sign-in" });
            }
            return { data: session };
          },
        },
      },
      user: {
        create: {
          before: async (user: { email: string }) => {
            if (!isAllowedEmail(config, user.email)) {
              throw new APIError("FORBIDDEN", { message: "Unable to complete sign-in" });
            }
            return { data: user };
          },
        },
      },
    },
    plugins: [magicLink({
      expiresIn: 300,
      // The pending identifier is replaced only after successful delivery.
      storeToken: { type: "custom-hasher", hash: async (token) => tokenHash(token) },
      rateLimit: { window: 60, max: 5 },
      sendMagicLink: guardedMagicLinkSender(config, deliver, async (token) => {
        // Better Auth stores the custom-hasher result as the identifier.
        await database.delete(schema.verification).where(
          eq(schema.verification.identifier, tokenHash(token)),
        );
      }, async (pending, delivered) => {
        await database.update(schema.verification).set({ identifier: tokenHash(delivered) }).where(
          eq(schema.verification.identifier, tokenHash(pending)),
        );
      }, logFailure),
    })],
  };
}
