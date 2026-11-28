"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "@/server/auth";

export async function signOut() {
  // nextCookies forwards Better Auth's expired cookie to the browser.
  await getAuth().api.signOut({ headers: await headers() });
  redirect("/sign-in");
}
