import "server-only";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { session, user, userAccess, verification } from "../db/schema";
import { isOwnerEmail, type ServerConfig } from "./config";
import { getDatabase } from "./database";
import { normalizeEmail } from "./user-access";

export type UserStatus = "Owner" | "Invited" | "Active" | "Off";
export type ManagedUser = {
  email: string;
  status: UserStatus;
  joinedAt: Date | null;
  lastSignInAt: Date | null;
};

export type UserChange = "invite" | "resend" | "cancel" | "disable" | "enable";
export type UserChangeResult = { ok: true } | {
  ok: false;
  error: "already-listed" | "invalid-email" | "invalid-action" | "delivery-failed" | "unavailable";
};

/** Trusted callers must authorize the configured owner before reading this projection. */
export async function listManagedUsers(config: ServerConfig): Promise<ManagedUser[]> {
  const rows = await getDatabase().select({
    accountEmail: user.email, invitedEmail: userAccess.email,
    enabled: userAccess.enabled, joinedAt: user.createdAt, lastSignInAt: user.lastSignInAt,
  }).from(user).fullJoin(userAccess, sql`lower(${user.email}) = ${userAccess.email}`);

  const entries = new Map<string, ManagedUser>();
  for (const row of rows) {
    const email = (row.accountEmail ?? row.invitedEmail)!.toLowerCase();
    const status = isOwnerEmail(config, email) ? "Owner" : row.accountEmail
      ? (row.enabled ? "Active" : "Off") : "Invited";
    entries.set(email, { email, status, joinedAt: row.joinedAt, lastSignInAt: row.lastSignInAt });
  }
  for (const email of config.OWNER_EMAILS) {
    if (!entries.has(email)) entries.set(email, { email, status: "Owner", joinedAt: null, lastSignInAt: null });
  }
  return [...entries.values()].sort((a, b) => a.email.localeCompare(b.email));
}

/** Trusted callers must authorize the configured owner before changing access. */
export async function changeUserAccess(
  config: ServerConfig, address: string, action: UserChange,
): Promise<UserChangeResult> {
  const email = typeof address === "string" ? normalizeEmail(address) : null;
  if (!email) return { ok: false, error: "invalid-email" };
  if (isOwnerEmail(config, email)) return { ok: false, error: action === "invite" ? "already-listed" : "invalid-action" };

  return getDatabase().transaction(async (tx): Promise<UserChangeResult> => {
    // Serialize management of a normalized address even before it has a grant.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${email}, 0))`);
    const [account] = await tx.select({ id: user.id }).from(user)
      .where(sql`lower(${user.email}) = ${email}`).for("update");
    const [grant] = await tx.select({ enabled: userAccess.enabled }).from(userAccess).where(eq(userAccess.email, email)).for("update");

    if (action === "invite") {
      if (account || grant) return { ok: false, error: "already-listed" };
      await tx.insert(userAccess).values({ email, generation: randomUUID() });
    } else if (action === "resend" || action === "cancel") {
      if (account || !grant?.enabled) return { ok: false, error: "invalid-action" };
      if (action === "cancel") await tx.delete(userAccess).where(eq(userAccess.email, email));
    } else if (action === "disable") {
      if (!account || !grant?.enabled) return { ok: false, error: "invalid-action" };
      await tx.update(userAccess).set({ enabled: false, generation: randomUUID() }).where(eq(userAccess.email, email));
      await tx.delete(session).where(eq(session.userId, account.id));
    } else if (action === "enable") {
      if (!account || grant?.enabled) return { ok: false, error: "invalid-action" };
      const generation = randomUUID();
      await tx.insert(userAccess).values({ email, enabled: true, generation })
        .onConflictDoUpdate({ target: userAccess.email, set: { enabled: true, generation } });
    } else {
      return { ok: false, error: "invalid-action" };
    }

    if (action === "disable" || action === "cancel") {
      // Better Auth's magic-link verification value contains its recipient.
      // Only its JSON object values have an email field; use a guarded parse
      // so unrelated verification row formats do not abort revocation.
      await tx.delete(verification).where(sql`case
        when pg_input_is_valid(${verification.value}, 'jsonb') then
          lower((${verification.value}::jsonb)->>'email') = ${email}
        else false end`);
    }
    return { ok: true };
  });
}
