import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes, randomUUID } from "node:crypto";

import { accessAuthAdapter } from "./access-auth-adapter";
import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware, isAPIError } from "better-auth/api";
import { magicLink } from "better-auth/plugins";
import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import * as schema from "../db/schema";
import { googleSignInAvailable, type ServerConfig } from "./config";
import { getEmailAccess } from "./user-access";
import type { FailureLogger } from "./failure-logger";

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

/** Keep disallowed addresses indistinguishable at the delivery boundary. */
export function guardedMagicLinkSender(
  access: (email: string) => ReturnType<typeof getEmailAccess>,
  deliver: (email: string, url: string) => Promise<void>,
  revoke: (token: string) => Promise<void>,
  activate: (pending: string, delivered: string) => Promise<void>,
  logFailure?: FailureLogger,
) {
  return async ({ email, url, token }: { email: string; url: string; token: string }) => {
    const grant = await access(email);
    if (!grant) return;
    const random = randomBytes(32).toString("base64url");
    const delivered = grant.owner ? random : `${grant.generation}.${random}`;
    const deliveryUrl = new URL(url);
    deliveryUrl.searchParams.set("token", delivered);
    try {
      await deliver(email, deliveryUrl.toString());
      const current = await access(email);
      if (current && current.owner === grant.owner && current.generation === grant.generation) {
        await activate(token, delivered);
      } else {
        await revoke(token);
      }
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
  // Provisioning hooks must read through the active transaction, even when
  // every connection in the pool is already in use by concurrent callbacks.
  const transaction = new AsyncLocalStorage<NodePgDatabase<typeof schema>>();
  const currentDatabase = () => transaction.getStore() ?? database;
  const access = (email: string) => getEmailAccess(config, currentDatabase(), email);
  async function requireSignInAccess(email: string, token: unknown) {
    const grant = await access(email);
    if (!grant || (!grant.owner && (typeof token !== "string" || token.split(".")[0] !== grant.generation))) {
      throw new APIError("FORBIDDEN", { message: "Unable to complete sign-in" });
    }
    return grant;
  }
  const validateUserInfo: NonNullable<NonNullable<BetterAuthOptions["user"]>["validateUserInfo"]> = async ({ user, source }) => {
    if (source.method !== "oauth" || source.oauth?.providerId !== "google") return;
    const denied = { error: "sign_in_refused" };
    if (!user.email || user.emailVerified !== true) return denied;
    const grant = await access(user.email);
    if (!grant) return denied;
    if (source.action === "create-user") return grant.owner ? denied : undefined;
    if (!user.id) return denied;
    const [existing] = await currentDatabase().select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, user.id));
    if (!existing || existing.email !== user.email) return denied;
  };
  // Every Google account write in the authorization-code flow carries its provider ID.
  // The database adapter accepts null to clear nullable token columns.
  const discardGoogleTokens = async (account: { providerId?: string }) => {
    if (account.providerId !== "google") return;
    return { data: { ...account, accessToken: null, refreshToken: null, idToken: null,
      accessTokenExpiresAt: null, refreshTokenExpiresAt: null } };
  };

  return {
    baseURL: new URL(config.BETTER_AUTH_URL).origin,
    secret: config.BETTER_AUTH_SECRET,
    database: accessAuthAdapter(config, database, transaction),
    telemetry: { enabled: false },
    logger: { disabled: true },
    socialProviders: googleSignInAvailable(config) ? {
      google: {
        clientId: config.GOOGLE_CLIENT_ID!,
        clientSecret: config.GOOGLE_CLIENT_SECRET!,
        prompt: "select_account" as const,
        includeGrantedScopes: false,
      },
    } : {},
    user: { validateUserInfo },
    account: { storeAccountCookie: false },
    // Explicit linking and token APIs are outside this identity-only sign-in flow.
    disabledPaths: ["/link-social", "/get-access-token", "/refresh-token", "/account-info", "/unlink-account"],
    hooks: { before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-in/social" && ctx.body?.provider === "google" &&
          (ctx.body.idToken || ctx.body.scopes || ctx.body.additionalParams || ctx.body.loginHint || ctx.body.requestSignUp)) {
        throw new APIError("BAD_REQUEST", { message: "Unable to complete sign-in" });
      }
    }) },
    onAPIError: { errorURL: "/sign-in", onError: (error: unknown) => {
      if (!isAPIError(error)) throw new APIError("INTERNAL_SERVER_ERROR", { message: "Authentication failed" });
    } },
    session: {
      expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24,
      additionalFields: { accessGeneration: { type: "string" as const, required: false, input: false } },
    },
    rateLimit: { enabled: true, storage: "database" as const, customStorage: {
      consume: async (key: string, rule: { window: number; max: number }) => {
        try {
          const now = Date.now();
          // All configured rules expire within 60 seconds. Only remove rows whose
          // newest accepted request has expired under every configured rule.
          await database.delete(schema.rateLimit).where(sql`${schema.rateLimit.lastRequest} <= ${now - 60000}`);
          const active = sql`array(select t from unnest(${schema.rateLimit.requests}) as t where t > ${now - rule.window * 1000})`;
          const next = sql`case when cardinality(${active}) < ${rule.max} then array_append(${active}, ${now}::bigint) else ${active} end`;
          const [row] = await database.insert(schema.rateLimit).values({ id: randomUUID(), key, count: 1, lastRequest: now, requests: [now] })
            .onConflictDoUpdate({ target: schema.rateLimit.key, set: {
              requests: next,
              count: sql`cardinality(${active}) + 1`,
              // Older sampled requests may reach this atomic upsert last.
              lastRequest: sql`case when cardinality(${active}) < ${rule.max} then greatest(${now}::bigint, ${schema.rateLimit.lastRequest}) else ${schema.rateLimit.lastRequest} end`,
            } }).returning();
          return { allowed: row.count <= rule.max, retryAfter: row.count <= rule.max ? null : Math.max(1, Math.ceil((Math.min(...row.requests) + rule.window * 1000 - now) / 1000)) };
        } catch {
          return { allowed: false, retryAfter: 60 };
        }
      },
    } },
    databaseHooks: {
      account: { create: { before: discardGoogleTokens }, update: { before: discardGoogleTokens } },
      session: {
        create: {
          before: async (session: { userId: string }, context: { query?: Record<string, unknown>; path?: string; params?: Record<string, unknown> } | null) => {
            const [user] = await currentDatabase().select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, session.userId));
            if (!user) {
              throw new APIError("FORBIDDEN", { message: "Unable to complete sign-in" });
            }
            const grant = context?.path === "/callback/:id" && context.params?.id === "google"
              ? await access(user.email) : await requireSignInAccess(user.email, context?.query?.token);
            if (!grant) throw new APIError("FORBIDDEN", { code: "sign_in_refused", message: "Unable to complete sign-in" });
            return { data: { ...session, accessGeneration: grant.generation } };
          },
        },
      },
      user: {
        create: {
          before: async (user: { email: string; emailVerified?: boolean }, context: { query?: Record<string, unknown>; path?: string; params?: Record<string, unknown> } | null) => {
            const google = context?.path === "/callback/:id" && context.params?.id === "google";
            const grant = google ? await access(user.email) : await requireSignInAccess(user.email, context?.query?.token);
            if (!grant || (google && (grant.owner || user.emailVerified !== true))) {
              throw new APIError("FORBIDDEN", { code: "sign_in_refused", message: "Unable to complete sign-in" });
            }
            return { data: { ...user, accessGeneration: grant.generation } };
          },
        },
      },
    },
    plugins: [magicLink({
      expiresIn: 300,
      // The pending identifier is replaced only after successful delivery.
      storeToken: { type: "custom-hasher", hash: async (token) => tokenHash(token) },
      rateLimit: { window: 60, max: 5 },
      sendMagicLink: guardedMagicLinkSender(access, deliver, async (token) => {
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
