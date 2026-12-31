import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import * as schema from "../db/schema";
import { isOwnerEmail, type ServerConfig } from "./config";

type AccessDatabase = Pick<NodePgDatabase<typeof schema>, "select">;
type AccessTransaction = Pick<NodePgDatabase<typeof schema>, "execute">;

export function normalizeEmail(address: string): string | null {
  const normalized = address.trim().toLowerCase();
  return z.email().safeParse(normalized).success ? normalized : null;
}

/** Serialize management and authentication writes for one normalized address. */
export async function lockEmailAccess(transaction: AccessTransaction, email: string) {
  await transaction.execute(sql`select pg_advisory_xact_lock(hashtextextended(${email}, 0))`);
}

/** A generation belongs to one uninterrupted period of access. */
export async function getEmailAccess(config: ServerConfig, database: AccessDatabase, address: string) {
  const email = normalizeEmail(address);
  if (!email || config.OWNER_EMAILS.size === 0) return null;
  if (isOwnerEmail(config, email)) return { owner: true, generation: null } as const;
  try {
    const [grant] = await database.select({
      enabled: schema.userAccess.enabled,
      generation: schema.userAccess.generation,
    }).from(schema.userAccess).where(eq(schema.userAccess.email, email));
    return grant?.enabled ? { owner: false, generation: grant.generation } as const : null;
  } catch {
    // Drizzle's query error includes SQL parameters. Never propagate it or log
    // the supplied address at the shared access boundary.
    console.error(JSON.stringify({ event: "user_access_lookup_failure", errorCode: "USER_ACCESS_LOOKUP_FAILED" }));
    return null;
  }
}

export async function canUseSession(
  config: ServerConfig, database: AccessDatabase, address: string, generation: string | null | undefined,
) {
  const access = await getEmailAccess(config, database, address);
  return !!access && (access.owner || access.generation === generation);
}
