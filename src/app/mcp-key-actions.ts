"use server";

import { getSettingsSession } from "@/server/session";
import { createMcpKey, replaceMcpKey } from "@/server/mcp-keys-db";
import { getServerConfig } from "@/server/env";
import { redirect } from "next/navigation";

async function changeKey(change: typeof createMcpKey) {
  const session = await getSettingsSession();
  if (!session) redirect("/sign-in");
  const origin = new URL(getServerConfig().BETTER_AUTH_URL).origin;
  const result = await change(session.user.id);
  if (!result) return null;
  return { ...result, origin };
}

export async function createKey() {
  return changeKey(createMcpKey);
}

export async function replaceKey() {
  return changeKey(replaceMcpKey);
}
