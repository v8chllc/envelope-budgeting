"use server";

import "server-only";
import { isOwnerEmail } from "./config";
import { getServerConfig } from "./env";
import { createMailDelivery } from "./mail-delivery";
import { getSettingsSession } from "./session";
import { normalizeEmail } from "./user-access";
import { changeUserAccess, listManagedUsers, type UserChange, type UserChangeResult } from "./user-management-db";

async function authorizeOwner() {
  const session = await getSettingsSession();
  const config = getServerConfig();
  return session && isOwnerEmail(config, session.user.email) ? config : null;
}

export async function getManagedUsers() {
  try {
    const config = await authorizeOwner();
    return config ? await listManagedUsers(config) : null;
  } catch {
    return null;
  }
}

async function change(address: string, action: UserChange): Promise<UserChangeResult | null> {
  try {
    const config = await authorizeOwner();
    if (!config) return null;
    const result = await changeUserAccess(config, address, action);
    if (!result.ok || (action !== "invite" && action !== "resend")) return result;

    // Keep the invitation even if the mail provider is unavailable.
    try {
      await createMailDelivery(config, "invitation")(normalizeEmail(address)!, new URL("/sign-in", config.BETTER_AUTH_URL).toString());
    } catch {
      console.error(JSON.stringify({ event: "invitation_delivery_failure", errorCode: "INVITATION_DELIVERY_FAILED" }));
      return { ok: false, error: "delivery-failed" };
    }
    return result;
  } catch {
    return { ok: false, error: "unavailable" };
  }
}

export async function inviteUser(address: string) {
  return change(address, "invite");
}

export async function resendInvitation(address: string) {
  return change(address, "resend");
}

export async function cancelInvitation(address: string) {
  return change(address, "cancel");
}

export async function disableUser(address: string) {
  return change(address, "disable");
}

export async function enableUser(address: string) {
  return change(address, "enable");
}
