import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import * as schema from "../db/schema";
import { isOwnerEmail, type ServerConfig } from "./config";

type AccessDatabase = Pick<NodePgDatabase<typeof schema>, "select">;

export function normalizeEmail(address: string): string | null {
  const normalized = address.trim().toLowerCase();
  return z.email().safeParse(normalized).success ? normalized : null;
}

/** A generation belongs to one uninterrupted period of access. */
export async function getEmailAccess(config: ServerConfig, database: AccessDatabase, address: string) {
  const email = normalizeEmail(address);
  if (!email || config.OWNER_EMAILS.size === 0) return null;
  if (isOwnerEmail(config, email)) return { owner: true, generation: null } as const;
  const [grant] = await database.select({
    enabled: schema.userAccess.enabled,
    generation: schema.userAccess.generation,
  }).from(schema.userAccess).where(eq(schema.userAccess.email, email));
  return grant?.enabled ? { owner: false, generation: grant.generation } as const : null;
}

export async function canUseSession(
  config: ServerConfig, database: AccessDatabase, address: string, generation: string | null | undefined,
) {
  const access = await getEmailAccess(config, database, address);
  return !!access && (access.owner || access.generation === generation);
}
