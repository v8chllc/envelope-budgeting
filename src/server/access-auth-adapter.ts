import type { AsyncLocalStorage } from "node:async_hooks";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import type { BetterAuthOptions, DBAdapter } from "better-auth";
import { APIError } from "better-auth/api";
import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "../db/schema";
import type { ServerConfig } from "./config";
import { getEmailAccess, lockEmailAccess, normalizeEmail } from "./user-access";

type AuthDatabase = NodePgDatabase<typeof schema>;

function forbidden(): never {
  // The OAuth callback redirects coded API errors to the generic sign-in page.
  throw new APIError("FORBIDDEN", { code: "sign_in_refused", message: "Unable to complete sign-in" });
}

/** Recheck the generation selected by the hook while holding the management lock
 * through the actual adapter write, including the last successful sign-in time. */
export function accessAuthAdapter(config: ServerConfig, database: AuthDatabase, transaction: AsyncLocalStorage<AuthDatabase>) {
  return (options: BetterAuthOptions): DBAdapter => {
    function guardedAdapter(connection: AuthDatabase): DBAdapter {
      const adapter = drizzleAdapter(connection, { provider: "pg", schema })(options);
      const originalCreate = adapter.create;
      const create: DBAdapter["create"] = async <T extends Record<string, unknown>, R = T>(input: {
        model: string; data: Omit<T, "id">; select?: string[]; forceAllowId?: boolean;
      }): Promise<R> => {
        if (input.model !== "user" && input.model !== "session") return originalCreate<T, R>(input);
        return connection.transaction(async (tx) => {
          const data = input.data as Record<string, unknown>;
          const userId = input.model === "session" ? data.userId : null;
          const account = typeof userId === "string"
            ? (await tx.select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, userId)))[0]
            : null;
          const address = input.model === "user" ? data.email : account?.email;
          const email = typeof address === "string" ? normalizeEmail(address) : null;
          if (!email) forbidden();
          await lockEmailAccess(tx, email);
          const grant = await getEmailAccess(config, tx, email);
          if (!grant || grant.generation !== data.accessGeneration) forbidden();

          const transactionAdapter = drizzleAdapter(tx, { provider: "pg", schema })(options);
          if (input.model === "user") {
            // The hook carries the checked generation to this boundary; the user
            // table itself does not store it.
            const { accessGeneration: _generation, ...userData } = data;
            void _generation;
            return transactionAdapter.create<Record<string, unknown>, R>({ ...input, data: userData });
          }

          const createdAt = data.createdAt;
          if (typeof userId !== "string" || !(createdAt instanceof Date)) forbidden();
          const created = await transactionAdapter.create<T, R>(input);
          await tx.update(schema.user)
            .set({ lastSignInAt: sql`greatest(${schema.user.lastSignInAt}, ${createdAt.toISOString()}::timestamptz)` })
            .where(eq(schema.user.id, userId));
          return created;
        });
      };
      adapter.create = create;
      // Better Auth creates the OAuth user and account in a single adapter transaction.
      // Reapply the write guard on that connection so its lock survives until commit.
      adapter.transaction = (callback) => connection.transaction((tx) =>
        transaction.run(tx, () => callback(guardedAdapter(tx))));
      return adapter;
    }
    return guardedAdapter(database);
  };
}
