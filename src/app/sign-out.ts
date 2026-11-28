"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { session } from "@/db/schema";
import { getDatabase } from "@/server/database";
import { getAuth } from "@/server/auth";

export async function signOut() {
  const requestHeaders = await headers();
  const current = await getAuth().api.getSession({ headers: requestHeaders });
  if (current) {
    try {
      await getDatabase().delete(session).where(eq(session.id, current.session.id));
    } catch {
      throw new Error("Sign-out failed");
    }
  }
  // nextCookies forwards Better Auth's expired cookie to the browser.
  await getAuth().api.signOut({ headers: requestHeaders });
  redirect("/sign-in");
}
