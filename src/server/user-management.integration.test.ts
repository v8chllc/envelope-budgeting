import { betterAuth } from "better-auth";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import * as schema from "../db/schema";
import { createAuthOptions } from "./auth-options";
import { parseServerConfig } from "./config";

const state = vi.hoisted(() => ({
  auth: undefined as unknown, config: undefined as unknown, headers: new Headers(), smtp: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("./database", () => ({ getDatabase: () => database }));
vi.mock("./auth", () => ({ getAuth: () => state.auth, getSettingsAuth: () => state.auth }));
vi.mock("./env", () => ({ getServerConfig: () => state.config }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error("REDIRECT " + url); }, notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: () => ({ refresh: () => {} }) }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: state.smtp }) } }));
vi.mock("resend", () => ({ Resend: class { constructor() { throw new Error("Unexpected provider"); } } }));

import HomePage from "../app/page";
import UsersPage from "../app/settings/users/page";
import CategoriesPage from "../app/settings/categories/page";
import { renderToStaticMarkup } from "react-dom/server";
import { signOut } from "../app/sign-out";
import { POST } from "../app/api/mcp/route";
import { addFolder, getBudgetTree } from "./budget-operations";
import { createMcpKey } from "./mcp-keys-db";
import { cancelInvitation, disableUser, enableUser, getManagedUsers, inviteUser, resendInvitation } from "./user-management";

const databaseUrl = localTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const pool = new Pool({ connectionString: databaseUrl });
const database = drizzle(pool, { schema });
const environment = {
  NODE_ENV: "test", DATABASE_URL: databaseUrl, BETTER_AUTH_URL: "http://localhost:3000",
  BETTER_AUTH_SECRET: "synthetic-management-secret-at-least-32-characters", OWNER_EMAILS: "owner@example.invalid,second-owner@example.invalid",
  MAIL_FROM_EMAIL: "login@example.invalid", MAIL_DELIVERY: "mailpit", MAILPIT_SMTP_HOST: "127.0.0.1", MAILPIT_SMTP_PORT: "1153",
};
const config = parseServerConfig(environment);
const links: { email: string; url: string }[] = [];
const auth = betterAuth(createAuthOptions(config, database, async (email, url) => { links.push({ email, url }); }));
const ownerEmail = "owner@example.invalid";
const personEmail = "invited@example.invalid";
let ip = 100;
async function clear() {
  await pool.query('TRUNCATE "user", "folder", "card", "verification", "rate_limit", "user_access" CASCADE');
}
beforeEach(async () => {
  await clear();
  state.config = config;
  state.auth = auth;
  state.headers = new Headers();
  state.smtp.mockReset().mockResolvedValue({});
  links.length = 0;
});
afterAll(async () => { await clear(); await pool.end(); });

async function requestLink(email: string) {
  const previous = links.length;
  const response = await auth.handler(new Request("http://localhost:3000/api/auth/sign-in/magic-link", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-forwarded-for": `192.0.2.${ip++}` },
    body: JSON.stringify({ email, callbackURL: "/" }),
  }));
  expect(response.status).toBe(200);
  return links.length === previous ? null : links.at(-1)!.url;
}
async function signIn(email: string) {
  const link = await requestLink(email);
  expect(link).toBeTruthy();
  const response = await auth.handler(new Request(link!, { headers: { "x-forwarded-for": `192.0.2.${ip++}` } }));
  const cookie = response.headers.getSetCookie().find((entry) => entry.startsWith("better-auth.session_token="));
  expect(cookie).toBeTruthy();
  state.headers = new Headers({ cookie: cookie!.split(";")[0], origin: "http://localhost:3000" });
  const session = await auth.api.getSession({ headers: state.headers });
  expect(session?.user.email).toBe(email);
  return { headers: state.headers, userId: session!.user.id };
}
function mcpRequest(key: string) {
  return new Request("http://localhost:3000/api/mcp", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, Accept: "application/json, text/event-stream", "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_categories", arguments: {} } }),
  });
}

it("lists configured owners, invites exactly once with normalized email, retries and cancels", async () => {
  await signIn(ownerEmail);
  expect(await getManagedUsers()).toEqual([
    { email: ownerEmail, status: "Owner", joinedAt: expect.any(Date), lastSignInAt: expect.any(Date) },
    { email: "second-owner@example.invalid", status: "Owner", joinedAt: null, lastSignInAt: null },
  ]);
  const results = await Promise.all([inviteUser(" Invited@Example.Invalid "), inviteUser(personEmail)]);
  expect(results).toContainEqual({ ok: true });
  expect(results).toContainEqual({ ok: false, error: "already-listed" });
  expect(state.smtp).toHaveBeenCalledTimes(1);
  expect(state.smtp.mock.calls[0][0]).toEqual({
    from: "login@example.invalid", to: personEmail, subject: "You’re invited to Envelope Budgeting",
    text: "You’re invited to Envelope Budgeting. Open this page to request a sign-in link: http://localhost:3000/sign-in",
  });
  expect(await getManagedUsers()).toContainEqual({ email: personEmail, status: "Invited", joinedAt: null, lastSignInAt: null });
  expect(await resendInvitation(personEmail)).toEqual({ ok: true });
  expect(state.smtp).toHaveBeenCalledTimes(2);
  const oldLink = await requestLink(personEmail);
  expect(oldLink).toBeTruthy();
  expect(await cancelInvitation(personEmail)).toEqual({ ok: true });
  expect((await getManagedUsers())?.some(row => row.email === personEmail)).toBe(false);
  expect(await requestLink(personEmail)).toBeNull();
  expect((await auth.handler(new Request(oldLink!))).headers.has("set-cookie")).toBe(false);
  expect(await inviteUser(personEmail)).toEqual({ ok: true });
  expect((await auth.handler(new Request(oldLink!))).headers.has("set-cookie")).toBe(false);
});

it("keeps a failed invitation and sends again without logging provider details or addresses", async () => {
  await signIn(ownerEmail);
  state.smtp.mockRejectedValueOnce(new Error(`provider secret: ${personEmail}`));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await inviteUser(personEmail)).toEqual({ ok: false, error: "delivery-failed" });
    expect(await getManagedUsers()).toContainEqual({ email: personEmail, status: "Invited", joinedAt: null, lastSignInAt: null });
    expect(log.mock.calls).toEqual([[JSON.stringify({ event: "invitation_delivery_failure", errorCode: "INVITATION_DELIVERY_FAILED" })]]);
    expect(await resendInvitation(personEmail)).toEqual({ ok: true });
    expect(state.smtp).toHaveBeenCalledTimes(2);
  } finally { log.mockRestore(); }
});

it("denies every nonowner action, preserves owner access and disallows stale operations", async () => {
  const owner = await signIn(ownerEmail);
  expect(await disableUser(ownerEmail)).toEqual({ ok: false, error: "invalid-action" });
  expect(await disableUser("SECOND-OWNER@example.invalid")).toEqual({ ok: false, error: "invalid-action" });
  expect(await inviteUser(ownerEmail)).toEqual({ ok: false, error: "already-listed" });
  expect(await inviteUser(personEmail)).toEqual({ ok: true });
  const person = await signIn(personEmail);
  await expect(UsersPage()).rejects.toThrow("NOT_FOUND");
  await createMcpKey(person.userId);
  await expect(UsersPage()).rejects.toThrow("NOT_FOUND");
  expect(renderToStaticMarkup(await CategoriesPage())).not.toContain("/settings/users");
  const before = await database.select().from(schema.userAccess);
  for (const operation of [inviteUser, resendInvitation, cancelInvitation, disableUser, enableUser]) {
    expect(await operation(ownerEmail)).toBeNull();
    expect(await operation(personEmail)).toBeNull();
  }
  expect(await getManagedUsers()).toBeNull();
  expect(await database.select().from(schema.userAccess)).toEqual(before);
  state.headers = owner.headers;
  await createMcpKey(owner.userId);
  expect(renderToStaticMarkup(await CategoriesPage())).toContain("/settings/users");
  expect(renderToStaticMarkup(await UsersPage())).toContain("Invite someone");
  expect(await resendInvitation(personEmail)).toEqual({ ok: false, error: "invalid-action" });
  expect(await cancelInvitation(personEmail)).toEqual({ ok: false, error: "invalid-action" });
  expect(await enableUser(personEmail)).toEqual({ ok: false, error: "invalid-action" });
  expect(await disableUser("missing@example.invalid")).toEqual({ ok: false, error: "invalid-action" });
  expect(await inviteUser("invalid-email")).toEqual({ ok: false, error: "invalid-email" });
});

it("refuses the next real page, server and MCP request after disable and restores the same budget and key on enable", async () => {
  const owner = await signIn(ownerEmail);
  await inviteUser(personEmail);
  const person = await signIn(personEmail);
  const key = (await createMcpKey(person.userId))!.key;
  expect((await getBudgetTree())?.folders).toEqual([]);
  expect(await addFolder({ name: "Private budget marker", parentFolderId: null })).toEqual({ ok: true, id: expect.any(String) });
  expect((await POST(mcpRequest(key))).status).toBe(200);
  const oldLink = await requestLink(personEmail);
  state.headers = owner.headers;
  const users = await getManagedUsers();
  expect(users).toContainEqual({ email: personEmail, status: "Active", joinedAt: expect.any(Date), lastSignInAt: expect.any(Date) });
  const serialized = JSON.stringify(users);
  expect(serialized).not.toContain("Private budget marker");
  expect(serialized).not.toContain(key);
  expect(serialized).not.toContain(person.headers.get("cookie")!);
  expect(serialized).not.toContain(new URL(oldLink!).searchParams.get("token")!);
  expect(users?.every(row => Object.keys(row).sort().join(",") === "email,joinedAt,lastSignInAt,status")).toBe(true);
  expect(await disableUser(personEmail)).toEqual({ ok: true });
  expect(await getManagedUsers()).toContainEqual({ email: personEmail, status: "Off", joinedAt: expect.any(Date), lastSignInAt: expect.any(Date) });
  expect(await database.select().from(schema.session).where(eq(schema.session.userId, person.userId))).toEqual([]);
  state.headers = person.headers;
  await expect(HomePage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
  expect(await addFolder({ name: "Refused", parentFolderId: null })).toBeNull();
  expect((await POST(mcpRequest(key))).status).toBe(401);
  expect((await auth.handler(new Request(oldLink!))).headers.has("set-cookie")).toBe(false);
  expect(await requestLink(personEmail)).toBeNull();
  state.headers = owner.headers;
  expect(await enableUser(personEmail)).toEqual({ ok: true });
  state.headers = person.headers;
  expect(await getBudgetTree()).toBeNull();
  expect((await auth.handler(new Request(oldLink!))).headers.has("set-cookie")).toBe(false);
  expect((await POST(mcpRequest(key))).status).toBe(200);
  const restored = await signIn(personEmail);
  expect(restored.userId).toBe(person.userId);
  expect((await getBudgetTree())?.folders).toEqual([expect.objectContaining({ name: "Private budget marker" })]);
  const [signedIn] = await database.select({ lastSignInAt: schema.user.lastSignInAt }).from(schema.user).where(eq(schema.user.id, restored.userId));
  await expect(signOut()).rejects.toThrow(/^REDIRECT \/sign-in$/);
  state.headers = owner.headers;
  expect(await getManagedUsers()).toContainEqual({ email: personEmail, status: "Active", joinedAt: expect.any(Date), lastSignInAt: signedIn.lastSignInAt });
});

it("enables an existing unrecorded account with no grant and denies all when owners are empty", async () => {
  const owner = await signIn(ownerEmail);
  await database.insert(schema.user).values({ id: "existing", name: "Example", email: personEmail });
  expect(await getManagedUsers()).toContainEqual({ email: personEmail, status: "Off", joinedAt: expect.any(Date), lastSignInAt: null });
  expect(await enableUser(personEmail)).toEqual({ ok: true });
  const person = await signIn(personEmail);
  const key = (await createMcpKey(person.userId))!.key;
  state.config = parseServerConfig({ ...environment, OWNER_EMAILS: "" });
  expect(await getBudgetTree()).toBeNull();
  expect((await POST(mcpRequest(key))).status).toBe(401);
  state.headers = owner.headers;
  expect(await getManagedUsers()).toBeNull();
});

it("cancellation wins when first sign-in pauses after the user access hook", async () => {
  const owner = await signIn(ownerEmail);
  await inviteUser(personEmail);
  const oldLink = await requestLink(personEmail);
  expect(oldLink).toBeTruthy();
  const options = createAuthOptions(config, database, async () => {});
  const reached = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const before = options.databaseHooks.user.create.before;
  options.databaseHooks.user.create.before = async (user, context) => {
    const result = await before(user, context);
    reached.resolve();
    await resume.promise;
    return result;
  };
  const racingAuth = betterAuth(options);
  const response = racingAuth.handler(new Request(oldLink!));
  try {
    await reached.promise;
    state.headers = owner.headers;
    expect(await cancelInvitation(personEmail)).toEqual({ ok: true });
  } finally {
    resume.resolve();
    await response;
  }
  expect((await response).headers.has("set-cookie")).toBe(false);
  expect(await database.select().from(schema.user).where(eq(schema.user.email, personEmail))).toEqual([]);
  expect((await getManagedUsers())?.some(row => row.email === personEmail)).toBe(false);
  expect(await inviteUser(personEmail)).toEqual({ ok: true });
});

it("disable wins when another sign-in pauses after the session access hook", async () => {
  const owner = await signIn(ownerEmail);
  await inviteUser(personEmail);
  const person = await signIn(personEmail);
  const [beforeSignIn] = await database.select({ lastSignInAt: schema.user.lastSignInAt })
    .from(schema.user).where(eq(schema.user.id, person.userId));
  const oldLink = await requestLink(personEmail);
  expect(oldLink).toBeTruthy();

  const options = createAuthOptions(config, database, async () => {});
  const reached = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const before = options.databaseHooks.session.create.before;
  options.databaseHooks.session.create.before = async (session, context) => {
    const result = await before(session, context);
    reached.resolve();
    await resume.promise;
    return result;
  };
  const racingAuth = betterAuth(options);
  const response = racingAuth.handler(new Request(oldLink!));
  try {
    await reached.promise;
    state.headers = owner.headers;
    expect(await disableUser(personEmail)).toEqual({ ok: true });
    expect(await enableUser(personEmail)).toEqual({ ok: true });
  } finally {
    resume.resolve();
    await response;
  }
  expect((await response).headers.has("set-cookie")).toBe(false);
  expect(await database.select().from(schema.session).where(eq(schema.session.userId, person.userId))).toEqual([]);
  const [afterSignIn] = await database.select({ lastSignInAt: schema.user.lastSignInAt })
    .from(schema.user).where(eq(schema.user.id, person.userId));
  expect(afterSignIn).toEqual(beforeSignIn);
});

it("fails closed without propagating address-bearing query errors through page, server, MCP and delivery paths", async () => {
  await signIn(ownerEmail);
  await inviteUser(personEmail);
  const person = await signIn(personEmail);
  const key = (await createMcpKey(person.userId))!.key;

  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  // Use a real PostgreSQL query failure in the isolated database. Drizzle's
  // unsanitized exception would include the invited address as a parameter.
  await pool.query("alter table user_access rename to user_access_test_hidden");
  try {
    await expect(HomePage()).rejects.toThrow(/^REDIRECT \/sign-in$/);
    expect(await addFolder({ name: "Refused", parentFolderId: null })).toBeNull();
    expect((await POST(mcpRequest(key))).status).toBe(401);
    expect(await requestLink(personEmail)).toBeNull();
    const expected = JSON.stringify({ event: "user_access_lookup_failure", errorCode: "USER_ACCESS_LOOKUP_FAILED" });
    expect(log.mock.calls).toHaveLength(4);
    expect(log.mock.calls.every(args => args.length === 1 && args[0] === expected)).toBe(true);
  } finally {
    await pool.query("alter table user_access_test_hidden rename to user_access");
    log.mockRestore();
  }
});
