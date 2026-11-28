import { betterAuth } from "better-auth";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import * as schema from "../db/schema";
import { createAuthOptions } from "../server/auth-options";
import { parseServerConfig } from "../server/config";

const state = vi.hoisted(() => ({ auth: undefined as unknown, config: undefined as unknown, headers: new Headers() }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/database", () => ({ getDatabase: () => database }));
vi.mock("@/server/auth", () => ({ getAuth: () => state.auth }));
vi.mock("@/server/env", () => ({ getServerConfig: () => state.config }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error("REDIRECT " + url); } }));
import HomePage from "./page";
import SignInPage from "./sign-in/page";
import { signOut } from "./sign-out";

const databaseUrl = localTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const pool = new Pool({ connectionString: databaseUrl });
const database = drizzle(pool, { schema });
const environment = {
  NODE_ENV: "test", DATABASE_URL: databaseUrl, BETTER_AUTH_URL: "http://localhost:3000",
  BETTER_AUTH_SECRET: "synthetic-page-integration-secret-at-least-32-characters", AUTH_EMAIL_ALLOWLIST: "owner@example.invalid",
  MAIL_FROM_EMAIL: "login@example.invalid", MAIL_DELIVERY: "mailpit", MAILPIT_SMTP_HOST: "127.0.0.1", MAILPIT_SMTP_PORT: "1025",
};
const config = parseServerConfig(environment);
const links: string[] = [];
const auth = betterAuth(createAuthOptions(config, database, async (_email, url) => { links.push(url); }));
state.auth = auth;
state.config = config;
beforeEach(async () => {
  await pool.query('TRUNCATE "session", "account", "user", "verification", "rate_limit" CASCADE');
  state.headers = new Headers(); state.config = config; links.length = 0;
});
afterAll(async () => { await pool.end(); });
async function signIn() {
  const request = new Request("http://localhost:3000/api/auth/sign-in/magic-link", {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-forwarded-for": "192.0.2.70" },
    body: JSON.stringify({ email: "owner@example.invalid", callbackURL: "/" }),
  });
  expect((await auth.handler(request)).status).toBe(200);
  const response = await auth.handler(new Request(links[0]));
  const cookie = response.headers.getSetCookie().find((entry) => entry.startsWith("better-auth.session_token="));
  expect(cookie).toBeTruthy();
  state.headers = new Headers({ cookie: cookie!.split(";")[0], origin: "http://localhost:3000" });
}
describe.sequential("exported page and sign-out server paths", () => {
  it("redirects anonymous and invalid-cookie home requests to sign-in", async () => {
    await expect(HomePage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
    state.headers = new Headers({ cookie: "better-auth.session_token=invalid" });
    await expect(HomePage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
    const html = renderToStaticMarkup(await SignInPage());
    expect(html).toContain("Envelope Budgeting");
    expect(html).toContain("Single-user app. Only the allowed address receives a link.");
    expect(html).toContain("Sign in with a magic link");
  });
  it("renders a real authenticated session and redirects the signed-in sign-in page", async () => {
    await signIn();
    const html = renderToStaticMarkup(await HomePage());
    expect(html).toContain("Signed in as owner@example.invalid");
    expect(html).toContain("Sign out");
    await expect(SignInPage()).rejects.toThrow(/^REDIRECT \/$/);
  });
  it("deletes the real session through the exported sign-out action and redirects", async () => {
    await signIn();
    expect(await database.select().from(schema.session)).toHaveLength(1);
    await expect(signOut()).rejects.toThrow(/^REDIRECT \/sign-in$/);
    expect(await database.select().from(schema.session)).toHaveLength(0);
    await expect(HomePage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
  });
  it("does not redirect when revocation fails", async () => {
    await signIn();
    const [current] = await database.select().from(schema.session);
    await pool.query(`CREATE FUNCTION test_session_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private-session-marker'; END $$`);
    await pool.query(`CREATE TRIGGER test_session_failure BEFORE DELETE ON "session" FOR EACH ROW EXECUTE FUNCTION test_session_failure()`);
    try {
      const error = await signOut().then(() => new Error("unexpected success"), (error: Error) => error);
      expect(error.message).toBe("Sign-out failed");
      expect(JSON.stringify(error)).not.toContain(current.id);
      expect(error.message).not.toContain("private-session-marker");
      expect(await database.select().from(schema.session)).toHaveLength(1);
    } finally {
      await pool.query('DROP TRIGGER test_session_failure ON "session"');
      await pool.query('DROP FUNCTION test_session_failure()');
    }
  });
  it("denies an existing session after its address is removed from the allowlist", async () => {
    await signIn();
    state.config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "" });
    await expect(HomePage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
  });
});
