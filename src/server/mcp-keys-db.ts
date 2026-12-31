import "server-only";

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { user } from "../db/auth-schema";
import { mcpKey } from "../db/mcp-schema";
import { getEmailAccess } from "./user-access";
import { getDatabase } from "./database";
import { getServerConfig } from "./env";

const metadataFields = { createdAt: mcpKey.createdAt, lastUsedAt: mcpKey.lastUsedAt };

function hashKey(key: string) {
  return createHash("sha256").update(key).digest("hex");
}

/** Drizzle errors may contain credential hashes in query parameters. */
async function withKeyDatabase<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    throw new Error("Unable to access MCP key.");
  }
}

export async function getMcpKeyMetadata(userId: string) {
  return withKeyDatabase(async () => {
    const [row] = await getDatabase().select(metadataFields).from(mcpKey).where(eq(mcpKey.userId, userId));
    return row ?? null;
  });
}

/** Trusted callers must authorize the owner before creating a credential. */
export async function createMcpKey(userId: string) {
  return withKeyDatabase(async () => {
    const key = randomBytes(32).toString("hex");
    const [row] = await getDatabase().insert(mcpKey)
      .values({ id: randomUUID(), userId, keyHash: hashKey(key) })
      .onConflictDoNothing({ target: mcpKey.userId })
      .returning(metadataFields);
    return row ? { key, ...row } : null;
  });
}

/** Replace the current credential atomically, without returning its old value. */
export async function replaceMcpKey(userId: string) {
  return withKeyDatabase(async () => {
    const key = randomBytes(32).toString("hex");
    const [row] = await getDatabase().update(mcpKey)
      .set({ keyHash: hashKey(key), createdAt: new Date(), lastUsedAt: null })
      .where(eq(mcpKey.userId, userId)).returning(metadataFields);
    return row ? { key, ...row } : null;
  });
}

/** Trusted sandbox callers can remove the demo owner's credential. */
export async function removeMcpKey(userId: string) {
  return withKeyDatabase(async () => {
    await getDatabase().delete(mcpKey).where(eq(mcpKey.userId, userId));
  });
}

export async function authenticateMcpKey(key: string | null) {
  if (!key || !/^[0-9a-f]{64}$/.test(key)) return null;
  return withKeyDatabase(async () => getDatabase().transaction(async (tx) => {
    const hash = hashKey(key);
    // Lock the credential and the owning user so authorization and usage
    // recording are ordered with replacement and changes to the owner's email.
    const [owner] = await tx.select({ userId: user.id, email: user.email })
      .from(mcpKey).innerJoin(user, eq(mcpKey.userId, user.id))
      .where(eq(mcpKey.keyHash, hash)).for("update");
    if (!owner || !await getEmailAccess(getServerConfig(), tx, owner.email)) return null;

    const [identity] = await tx.update(mcpKey).set({ lastUsedAt: new Date() })
      .where(and(eq(mcpKey.userId, owner.userId), eq(mcpKey.keyHash, hash)))
      .returning({ userId: mcpKey.userId, keyId: mcpKey.id });
    return identity ?? null;
  }));
}
