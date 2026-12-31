import { createHash, randomUUID } from "node:crypto";
import { format } from "node:util";
import { betterAuth } from "better-auth";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import * as schema from "../db/schema";
import { createAuthOptions } from "./auth-options";
import { parseServerConfig } from "./config";
import { canUseSession, getEmailAccess, lockEmailAccess } from "./user-access";
import { changeUserAccess } from "./user-management-db";

vi.mock("server-only", () => ({}));
vi.mock("./database", () => ({ getDatabase: () => database }));

const databaseUrl = localTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const pool = new Pool({ connectionString: databaseUrl });
const database = drizzle(pool, { schema });
const environment = {
  NODE_ENV: "test", DATABASE_URL: databaseUrl,
  BETTER_AUTH_URL: "http://localhost:3000", BETTER_AUTH_SECRET: "synthetic-integration-secret-at-least-32-characters",
  MAIL_FROM_EMAIL: "login@example.invalid", MAIL_DELIVERY: "mailpit", MAILPIT_SMTP_HOST: "127.0.0.1", MAILPIT_SMTP_PORT: "1025",
};
const config = parseServerConfig({ ...environment, OWNER_EMAILS: "owner@example.invalid" });
function request(email: string, ip: string) {
  return new Request("http://localhost:3000/api/auth/sign-in/magic-link", {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-forwarded-for": ip },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
}
const observe = async (response: Response) => ({ status: response.status, headers: [...response.headers].sort(), body: await response.text() });
beforeEach(async () => { await pool.query('TRUNCATE "session", "account", "user", "verification", "rate_limit", "user_access" CASCADE'); });
afterAll(async () => { await pool.end(); });

describe.sequential("real Better Auth handler with captured delivery", () => {
  it("issues one hashed 300-second link and redeems it only once for a seven-day session", async () => {
    const messages: { email: string; url: string }[] = [];
    const auth = betterAuth(createAuthOptions(config, database, async (email, url) => { messages.push({ email, url }); }));
    const start = Date.now();
    const allowed = await auth.handler(request("owner@example.invalid", "192.0.2.10"));
    expect(allowed.status).toBe(200);
    expect(messages).toHaveLength(1);
    expect(messages[0].email).toBe("owner@example.invalid");
    const token = new URL(messages[0].url).searchParams.get("token")!;
    expect(token).toBeTruthy();
    const rows = await database.select().from(schema.verification);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain(token);
    expect(rows[0].identifier).toBe(createHash("sha256").update(token).digest("hex"));
    expect(rows[0].expiresAt.getTime() - start).toBeGreaterThanOrEqual(299000);
    expect(rows[0].expiresAt.getTime() - start).toBeLessThanOrEqual(301000);
    const other = await auth.handler(request("other@example.invalid", "192.0.2.11"));
    expect(await observe(other)).toEqual(await observe(allowed));
    expect(messages).toHaveLength(1);
    expect(await database.select().from(schema.user).where(eq(schema.user.email, "other@example.invalid"))).toHaveLength(0);
    const redeemedAt = Date.now();
    const first = await auth.handler(new Request(messages[0].url, { headers: { "x-forwarded-for": "192.0.2.12" } }));
    expect(first.headers.get("set-cookie")).toContain("session_token");
    const sessions = await database.select().from(schema.session);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].expiresAt.getTime() - redeemedAt).toBeGreaterThanOrEqual(604799000);
    expect(sessions[0].expiresAt.getTime() - redeemedAt).toBeLessThanOrEqual(604801000);
    const second = await auth.handler(new Request(messages[0].url, { headers: { "x-forwarded-for": "192.0.2.13" } }));
    expect(second.headers.has("set-cookie")).toBe(false);
    expect(second.headers.get("location")).toContain("INVALID_TOKEN");
  });
  it("admits an invited person only during the current grant generation, records sign-in, and preserves the account", async () => {
    const email = "invited@example.invalid";
    const generation = randomUUID();
    await database.insert(schema.userAccess).values({ email, generation });
    const links: string[] = [];
    const auth = betterAuth(createAuthOptions(config, database, async (_email, url) => { links.push(url); }));
    expect(await getEmailAccess(parseServerConfig({ ...environment, OWNER_EMAILS: "" }), database, email)).toBeNull();
    await auth.handler(request(email, "192.0.2.100"));
    expect(links).toHaveLength(1);
    const first = await auth.handler(new Request(links[0]));
    expect(first.headers.has("set-cookie")).toBe(true);
    const [user] = await database.select().from(schema.user).where(eq(schema.user.email, email));
    expect(user.lastSignInAt).toBeInstanceOf(Date);
    const [session] = await database.select().from(schema.session).where(eq(schema.session.userId, user.id));
    expect(session.accessGeneration).toBe(generation);
    expect(await canUseSession(config, database, email, session.accessGeneration)).toBe(true);
    await auth.handler(request(email, "192.0.2.101"));
    await database.update(schema.userAccess).set({ enabled: false, generation: randomUUID() }).where(eq(schema.userAccess.email, email));
    expect(await canUseSession(config, database, email, session.accessGeneration)).toBe(false);
    expect((await auth.handler(new Request(links[1]))).headers.has("set-cookie")).toBe(false);
    await database.update(schema.userAccess).set({ enabled: true, generation: randomUUID() }).where(eq(schema.userAccess.email, email));
    expect(await canUseSession(config, database, email, session.accessGeneration)).toBe(false);
    await auth.handler(request(email, "192.0.2.102"));
    expect((await auth.handler(new Request(links[2]))).headers.has("set-cookie")).toBe(true);
    const [same] = await database.select().from(schema.user).where(eq(schema.user.email, email));
    expect(same.id).toBe(user.id);
    expect(same.lastSignInAt!.getTime()).toBeGreaterThanOrEqual(user.lastSignInAt!.getTime());
    await database.delete(schema.session).where(eq(schema.session.userId, user.id));
    expect((await database.select().from(schema.user).where(eq(schema.user.id, user.id)))[0].lastSignInAt).toEqual(same.lastSignInAt);
    await database.delete(schema.userAccess).where(eq(schema.userAccess.email, email));
  });

  it("does not revive a delivered or in-flight link after access changes", async () => {
    const email = "invited@example.invalid";
    await database.insert(schema.userAccess).values({ email, generation: randomUUID() });
    const links: string[] = [];
    const auth = betterAuth(createAuthOptions(config, database, async (_email, url) => { links.push(url); }));
    await auth.handler(request(email, "192.0.2.103"));
    const racing = betterAuth(createAuthOptions(config, database, async (_email, url) => {
      links.push(url);
      await database.update(schema.userAccess).set({ enabled: false, generation: randomUUID() }).where(eq(schema.userAccess.email, email));
      await database.update(schema.userAccess).set({ enabled: true, generation: randomUUID() }).where(eq(schema.userAccess.email, email));
    }));
    await racing.handler(request(email, "192.0.2.104"));
    expect(links).toHaveLength(2);
    for (const link of links) expect((await auth.handler(new Request(link))).headers.has("set-cookie")).toBe(false);
    expect(await database.select().from(schema.user).where(eq(schema.user.email, email))).toHaveLength(0);
    await database.delete(schema.userAccess).where(eq(schema.userAccess.email, email));
  });
  it("refuses account creation when a link was issued by another allowlist", async () => {
    const links: string[] = [];
    const issuer = betterAuth(createAuthOptions(parseServerConfig({ ...environment, OWNER_EMAILS: "other@example.invalid" }), database, async (_email, url) => { links.push(url); }));
    expect((await issuer.handler(request("other@example.invalid", "192.0.2.20"))).status).toBe(200);
    expect(links).toHaveLength(1);
    const restricted = betterAuth(createAuthOptions(config, database, async () => { throw new Error("unexpected delivery"); }));
    const response = await restricted.handler(new Request(links[0], { headers: { "x-forwarded-for": "192.0.2.21" } }));
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(await database.select().from(schema.user).where(eq(schema.user.email, "other@example.invalid"))).toHaveLength(0);
  });
  it("refuses new sessions for an existing account removed from the allowlist", async () => {
    const links: string[] = [];
    const issuer = betterAuth(createAuthOptions(parseServerConfig({ ...environment, OWNER_EMAILS: "other@example.invalid" }), database, async (_email, url) => { links.push(url); }));
    await issuer.handler(request("other@example.invalid", "192.0.2.22"));
    expect((await issuer.handler(new Request(links[0]))).headers.has("set-cookie")).toBe(true);
    expect(await database.select().from(schema.session)).toHaveLength(1);
    await issuer.handler(request("other@example.invalid", "192.0.2.23"));
    const restricted = betterAuth(createAuthOptions(config, database, async () => {}));
    const response = await restricted.handler(new Request(links[1], { headers: { "x-forwarded-for": "192.0.2.24" } }));
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(await database.select().from(schema.session)).toHaveLength(1);
  });
  it("persists five requests per IP per 60 seconds and rejects the sixth", async () => {
    const deliver = vi.fn(async () => {});
    const auth = betterAuth(createAuthOptions(config, database, deliver));
    for (let i = 0; i < 5; i++) expect((await auth.handler(request("owner@example.invalid", "192.0.2.30"))).status).toBe(200);
    expect((await auth.handler(request("owner@example.invalid", "192.0.2.30"))).status).toBe(429);
    expect(deliver).toHaveBeenCalledTimes(5);
    const rows = await database.select().from(schema.rateLimit);
    expect(rows.some((row) => row.count >= 5 && row.key.includes("192.0.2.30"))).toBe(true);
    expect((await auth.handler(request("owner@example.invalid", "192.0.2.31"))).status).toBe(200);
  });
  it("starts a new quota window independent of intervening requests", async () => {
    const auth = betterAuth(createAuthOptions(config, database, async () => {}));
    const ip = "192.0.2.32";
    const start = Date.now();
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(start);
      expect((await auth.handler(request("owner@example.invalid", ip))).status).toBe(200);
      clock.mockReturnValue(start + 55000);
      expect((await auth.handler(request("owner@example.invalid", ip))).status).toBe(200);
      clock.mockReturnValue(start + 110000);
      for (let i = 0; i < 4; i++) expect((await auth.handler(request("owner@example.invalid", ip))).status).toBe(200);
    } finally { clock.mockRestore(); }
  });
  it("keeps each accepted request in the rolling quota and prunes expired clients", async () => {
    const auth = betterAuth(createAuthOptions(config, database, async () => {}));
    const clock = vi.spyOn(Date, "now");
    const start = Date.now();
    try {
      clock.mockReturnValue(start);
      expect((await auth.handler(request("owner@example.invalid", "192.0.2.80"))).status).toBe(200);
      clock.mockReturnValue(start + 55000);
      for (let i = 0; i < 4; i++) expect((await auth.handler(request("owner@example.invalid", "192.0.2.80"))).status).toBe(200);
      clock.mockReturnValue(start + 61000);
      expect((await auth.handler(request("owner@example.invalid", "192.0.2.80"))).status).toBe(200);
      expect((await auth.handler(request("owner@example.invalid", "192.0.2.80"))).status).toBe(429);
      clock.mockReturnValue(start + 116000);
      expect((await auth.handler(request("owner@example.invalid", "192.0.2.81"))).status).toBe(200);
      expect((await database.select().from(schema.rateLimit)).some((row) => row.key.includes("192.0.2.80"))).toBe(true);
      clock.mockReturnValue(start + 122000);
      expect((await auth.handler(request("owner@example.invalid", "192.0.2.82"))).status).toBe(200);
      expect((await database.select().from(schema.rateLimit)).some((row) => row.key.includes("192.0.2.80"))).toBe(false);
    } finally { clock.mockRestore(); }
  });
  it("preserves active quota when database writes arrive in reverse timestamp order", async () => {
    const first = betterAuth(createAuthOptions(config, database, async () => {}));
    const delayed = betterAuth(createAuthOptions(config, database, async () => {}));
    const ip = "192.0.2.83";
    const start = Date.now();
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(start + 55000);
      expect((await first.handler(request("owner@example.invalid", ip))).status).toBe(200);
      // A request sampled earlier can reach its upsert after the newer request.
      clock.mockReturnValue(start);
      expect((await delayed.handler(request("owner@example.invalid", ip))).status).toBe(200);
      const rows = await database.select().from(schema.rateLimit);
      const row = rows.find((entry) => entry.key.includes(ip));
      expect(row?.requests).toEqual([start + 55000, start]);
      expect(row?.lastRequest).toBe(start + 55000);
      clock.mockReturnValue(start + 61000);
      // Another client triggers cleanup while this client's 55-second entry lives.
      expect((await first.handler(request("owner@example.invalid", "192.0.2.84"))).status).toBe(200);
      expect((await database.select().from(schema.rateLimit)).some((entry) => entry.key.includes(ip))).toBe(true);
      for (let i = 0; i < 4; i++) expect((await first.handler(request("owner@example.invalid", ip))).status).toBe(200);
      expect((await first.handler(request("owner@example.invalid", ip))).status).toBe(429);
    } finally { clock.mockRestore(); }
  });
  it("calculates retry timing from the earliest active reverse-ordered timestamp", async () => {
    const first = betterAuth(createAuthOptions(config, database, async () => {}));
    const delayed = betterAuth(createAuthOptions(config, database, async () => {}));
    const ip = "192.0.2.85";
    const start = Date.now();
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(start + 55000);
      expect((await first.handler(request("owner@example.invalid", ip))).status).toBe(200);
      clock.mockReturnValue(start);
      expect((await delayed.handler(request("owner@example.invalid", ip))).status).toBe(200);
      clock.mockReturnValue(start + 56000);
      for (let i = 0; i < 3; i++) expect((await first.handler(request("owner@example.invalid", ip))).status).toBe(200);
      const response = await first.handler(request("owner@example.invalid", ip));
      expect(response.status).toBe(429);
      expect(response.headers.get("x-retry-after")).toBe("4");
      clock.mockReturnValue(start + 60000);
      expect((await first.handler(request("owner@example.invalid", ip))).status).toBe(200);
      expect((await first.handler(request("owner@example.invalid", ip))).status).toBe(429);
    } finally { clock.mockRestore(); }
  });
  it("denies quota storage failures without leaking database details", async () => {
    await pool.query(`CREATE FUNCTION test_quota_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private-quota-marker'; END $$`);
    await pool.query(`CREATE TRIGGER test_quota_failure BEFORE INSERT ON rate_limit FOR EACH ROW EXECUTE FUNCTION test_quota_failure()`);
    const logged: string[] = [];
    const spies = ["error", "warn", "log", "info", "debug"].map((key) => vi.spyOn(console, key as "error").mockImplementation((...values) => { logged.push(format(...values)); }));
    try {
      const auth = betterAuth(createAuthOptions(config, database, async () => {}));
      const response = await auth.handler(request("owner@example.invalid", "192.0.2.90"));
      expect(response.status).toBe(429);
      const output = logged.join(" ") + await response.text();
      for (const value of ["private-quota-marker", "192.0.2.90", "/sign-in/magic-link"]) expect(output).not.toContain(value);
    } finally {
      for (const spy of spies) spy.mockRestore();
      await pool.query('DROP TRIGGER test_quota_failure ON rate_limit');
      await pool.query('DROP FUNCTION test_quota_failure()');
    }
  });
  it("routes auth with a normalized loopback URL", async () => {
    const urlConfig = parseServerConfig({ ...environment, BETTER_AUTH_URL: "http://localhost:3000\\", OWNER_EMAILS: "owner@example.invalid" });
    const auth = betterAuth(createAuthOptions(urlConfig, database, async () => {}));
    expect((await auth.handler(request("owner@example.invalid", "192.0.2.91"))).status).toBe(200);
  });
  it("suppresses private details in unexpected verification write errors", async () => {
    await pool.query(`CREATE FUNCTION test_verification_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private-write-marker'; END $$`);
    await pool.query(`CREATE TRIGGER test_verification_failure BEFORE INSERT ON verification FOR EACH ROW EXECUTE FUNCTION test_verification_failure()`);
    const logged: string[] = [];
    const spies = ["error", "warn", "log", "info", "debug"].map((key) => vi.spyOn(console, key as "error").mockImplementation((...values) => { logged.push(format(...values)); }));
    try {
      const auth = betterAuth(createAuthOptions(config, database, async () => {}));
      const response = await auth.handler(request("owner@example.invalid", "192.0.2.50"));
      expect(response.status).toBe(500);
      const output = logged.join(" ") + await response.text();
      expect(output).not.toContain("private-write-marker");
      expect(output).not.toContain("owner@example.invalid");
    } finally {
      for (const spy of spies) spy.mockRestore();
      await pool.query('DROP TRIGGER test_verification_failure ON verification');
      await pool.query('DROP FUNCTION test_verification_failure()');
    }
  });
  it("cannot redeem a delivered link when delivery and cleanup both fail", async () => {
    const links: string[] = [];
    const auth = betterAuth(createAuthOptions(config, database, async (_email, url) => { links.push(url); throw new Error("synthetic delivery failure"); }));
    await pool.query(`CREATE FUNCTION test_cleanup_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic cleanup failure'; END $$`);
    await pool.query(`CREATE TRIGGER test_cleanup_failure BEFORE DELETE ON verification FOR EACH ROW EXECUTE FUNCTION test_cleanup_failure()`);
    try {
      expect((await auth.handler(request("owner@example.invalid", "192.0.2.60"))).status).toBe(500);
    } finally {
      await pool.query("DROP TRIGGER test_cleanup_failure ON verification");
      await pool.query("DROP FUNCTION test_cleanup_failure()");
    }
    expect(links).toHaveLength(1);
    expect(await database.select().from(schema.verification)).toHaveLength(1);
    expect((await auth.handler(new Request(links[0], { headers: { "x-forwarded-for": "192.0.2.61" } }))).headers.has("set-cookie")).toBe(false);
    expect(await database.select().from(schema.user)).toHaveLength(0);
  });
  it("revokes failed delivery and emits no address, link or token in logs or response", async () => {
    const links: string[] = [];
    const logged: string[] = [];
    const failureLogger = vi.fn((failure: unknown) => { logged.push(JSON.stringify(failure)); });
    const auth = betterAuth(createAuthOptions(config, database, async (email, url) => { links.push(url); throw new Error(`provider detail: ${email} ${url}`); }, failureLogger));
    const spies = ["error", "warn", "log", "info", "debug"].map((key) => vi.spyOn(console, key as "error").mockImplementation((...values) => { logged.push(format(...values)); }));
    let response: Response;
    try { response = await auth.handler(request("owner@example.invalid", "192.0.2.40")); } finally { for (const spy of spies) spy.mockRestore(); }
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(links).toHaveLength(1);
    expect(failureLogger).toHaveBeenCalledExactlyOnceWith({ severity: "error", event: "authentication_delivery_failure", errorCode: "AUTH_DELIVERY_FAILED" });
    const body = await response.text();
    const token = new URL(links[0]).searchParams.get("token")!;
    for (const value of ["owner@example.invalid", links[0], token, "provider detail"]) { expect(logged.join(" ")).not.toContain(value); expect(body).not.toContain(value); }
    expect(await database.select().from(schema.verification)).toHaveLength(0);
    const redemption = await auth.handler(new Request(links[0], { headers: { "x-forwarded-for": "192.0.2.41" } }));
    expect(redemption.headers.has("set-cookie")).toBe(false);
    expect(await database.select().from(schema.user)).toHaveLength(0);
  });
});

const googleSettings = { GOOGLE_CLIENT_ID: "synthetic-google-client", GOOGLE_CLIENT_SECRET: "synthetic-google-secret" };
const googleConfig = parseServerConfig({ ...environment, ...googleSettings, OWNER_EMAILS: "owner@example.invalid" });
const googleOrigin = "http://localhost:3000";
function googleStart(extra: Record<string, unknown> = {}) {
  return new Request(googleOrigin + "/api/auth/sign-in/social", {
    method: "POST", headers: { "content-type": "application/json", origin: googleOrigin },
    body: JSON.stringify({ provider: "google", callbackURL: "/", errorCallbackURL: "/sign-in", ...extra }),
  });
}
function cookieHeader(response: Response) {
  return response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
}
async function googleCallback(auth: { handler: (request: Request) => Promise<Response> }, claims: Record<string, unknown>, cancelled = false, providerFailure = false) {
  const started = await auth.handler(googleStart());
  expect(started.status).toBe(200);
  const authorization = new URL((await started.json()).url);
  expect(authorization.origin).toBe("https://accounts.google.com");
  expect(new Set(authorization.searchParams.get("scope")?.split(" "))).toEqual(new Set(["openid", "email", "profile"]));
  expect(authorization.searchParams.get("prompt")).toBe("select_account");
  expect(authorization.searchParams.get("include_granted_scopes")).not.toBe("true");
  expect(authorization.searchParams.get("redirect_uri")).toBe(googleOrigin + "/api/auth/callback/google");
  const url = new URL(googleOrigin + "/api/auth/callback/google");
  url.searchParams.set("state", authorization.searchParams.get("state")!);
  if (cancelled) url.searchParams.set("error", "access_denied");
  else url.searchParams.set("code", "synthetic-authorization-code");
  const encodedClaims = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const token = "eyJhbGciOiJSUzI1NiJ9." + encodedClaims + ".synthetic-signature";
  const transport = vi.fn(async (input: RequestInfo | URL) => {
    const target = input instanceof Request ? input.url : String(input);
    expect(target).toBe("https://oauth2.googleapis.com/token");
    if (providerFailure) return Response.json({ error: "synthetic-provider-error", error_description: "private-provider-detail" }, { status: 400 });
    return Response.json({ access_token: "synthetic-google-access", refresh_token: "synthetic-google-refresh",
      id_token: token, expires_in: 3600, scope: "openid email profile", token_type: "Bearer" });
  });
  const logged: string[] = [];
  const spies = ["error", "warn", "log", "info", "debug"].map((key) => vi.spyOn(console, key as "error").mockImplementation((...values) => { logged.push(format(...values)); }));
  vi.mocked(fetch).mockImplementation(transport);
  try {
    const response = await auth.handler(new Request(url, { headers: { cookie: cookieHeader(started) } }));
    expect(transport).toHaveBeenCalledTimes(cancelled ? 0 : 1);
    for (const value of [claims.email, url.href, "synthetic-authorization-code", "synthetic-google-access",
      "synthetic-google-refresh", token, "access_denied", "synthetic-provider-error", "private-provider-detail"]) {
      if (typeof value === "string") expect(logged.join(" ")).not.toContain(value);
    }
    return response;
  } finally {
    vi.mocked(fetch).mockImplementation(async () => { throw new Error("Unexpected network request"); });
    for (const spy of spies) spy.mockRestore();
  }
}
const ownerClaims = { sub: "synthetic-subject", name: "Synthetic owner", email: "owner@example.invalid", email_verified: true };
async function createOwner() {
  const links: string[] = [];
  const auth = betterAuth(createAuthOptions(config, database, async (_email, url) => { links.push(url); }));
  expect((await auth.handler(request("owner@example.invalid", "192.0.2.101"))).status).toBe(200);
  const response = await auth.handler(new Request(links[0]));
  expect(cookieHeader(response)).toContain("session_token");
  expect((await auth.handler(new Request(googleOrigin + "/api/auth/sign-out", {
    method: "POST", headers: { cookie: cookieHeader(response), origin: googleOrigin },
  }))).status).toBe(200);
  return (await database.select().from(schema.user))[0].id;
}

describe.sequential("Google authorization-code sign-in", () => {
  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("Unexpected network request"); });
  });
  afterEach(() => { vi.mocked(fetch).mockRestore(); });

  it("links the magic-link owner, signs out, signs in again and never stores Google tokens", async () => {
    const owner = await createOwner();
    const auth = betterAuth(createAuthOptions(googleConfig, database, async () => {}));
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await googleCallback(auth, ownerClaims);
      expect(new URL(response.headers.get("location")!, googleOrigin).href).toBe(googleOrigin + "/");
      expect(cookieHeader(response)).toContain("session_token");
      expect(await database.select().from(schema.user)).toHaveLength(1);
      const sessions = await database.select().from(schema.session);
      expect(sessions).toHaveLength(1);
      expect(sessions[0].userId).toBe(owner);
      const accounts = await database.select().from(schema.account).where(eq(schema.account.providerId, "google"));
      expect(accounts).toHaveLength(1);
      expect(accounts[0]).toMatchObject({ userId: owner, accountId: ownerClaims.sub,
        accessToken: null, refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null });
      expect((await auth.handler(new Request(googleOrigin + "/api/auth/sign-out", {
        method: "POST", headers: { cookie: cookieHeader(response), origin: googleOrigin },
      }))).status).toBe(200);
    }
  });
  it.each([
    ["other email", { ...ownerClaims, email: "other@example.invalid" }],
    ["unverified email", { ...ownerClaims, email_verified: false }],
    ["missing email", { ...ownerClaims, email: undefined }],
  ])("refuses %s before creating a session, including previously linked subjects", async (_label, claims) => {
    await createOwner();
    const auth = betterAuth(createAuthOptions(googleConfig, database, async () => {}));
    const assertRefused = async () => {
      const result = await googleCallback(auth, claims);
      expect(result.headers.get("location")).toContain("/sign-in?error=");
      expect(cookieHeader(result)).not.toContain("session_token");
      expect(await database.select().from(schema.session)).toHaveLength(0);
      expect(await database.select().from(schema.user)).toHaveLength(1);
    };
    await assertRefused();
    const linked = await googleCallback(auth, ownerClaims);
    expect(cookieHeader(linked)).toContain("session_token");
    await auth.handler(new Request(googleOrigin + "/api/auth/sign-out", {
      method: "POST", headers: { cookie: cookieHeader(linked), origin: googleOrigin },
    }));
    await assertRefused();
  });
  it.each(["Google", "email link"])("admits an invited person first through %s and binds Google sessions to current access", async (method) => {
    const email = "invitee@example.invalid";
    const generation = randomUUID();
    const claims = { ...ownerClaims, sub: "synthetic-invitee", email };
    await database.insert(schema.userAccess).values({ email, generation });
    const links: string[] = [];
    const auth = betterAuth(createAuthOptions(googleConfig, database, async (_email, url) => { links.push(url); }));
    let first: Response;
    if (method === "Google") {
      first = await googleCallback(auth, claims);
    } else {
      expect((await auth.handler(request(email, "192.0.2.102"))).status).toBe(200);
      first = await auth.handler(new Request(links[0]));
    }
    expect(new URL(first.headers.get("location")!, googleOrigin).href).toBe(googleOrigin + "/");
    expect(cookieHeader(first)).toContain("session_token");
    const users = await database.select().from(schema.user);
    expect(users).toHaveLength(1);
    expect(users[0].email).toBe(email);
    expect(await database.select().from(schema.session)).toEqual([expect.objectContaining({ userId: users[0].id, accessGeneration: generation })]);
    if (method === "Google") {
      expect(await database.select().from(schema.account).where(eq(schema.account.providerId, "google"))).toEqual([
        expect.objectContaining({ userId: users[0].id, accountId: claims.sub, accessToken: null,
          refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null }),
      ]);
    }
    expect((await auth.handler(new Request(googleOrigin + "/api/auth/sign-out", {
      method: "POST", headers: { cookie: cookieHeader(first), origin: googleOrigin },
    }))).status).toBe(200);
    const signedIn = await googleCallback(auth, claims);
    expect(cookieHeader(signedIn)).toContain("session_token");
    const [session] = await database.select().from(schema.session);
    expect(session.userId).toBe(users[0].id);
    expect(await database.select().from(schema.user)).toHaveLength(1);
    expect(await database.select().from(schema.account).where(eq(schema.account.providerId, "google"))).toEqual([
      expect.objectContaining({ userId: users[0].id, accountId: claims.sub, accessToken: null,
        refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null }),
    ]);
    expect(session.accessGeneration).toBe(generation);
    expect(await canUseSession(googleConfig, database, email, session.accessGeneration)).toBe(true);
    const [account] = await database.select().from(schema.user);
    expect(account.lastSignInAt?.getTime()).toBeGreaterThanOrEqual(session.createdAt.getTime());

    await database.update(schema.userAccess).set({ enabled: false, generation: randomUUID() }).where(eq(schema.userAccess.email, email));
    expect(await canUseSession(googleConfig, database, email, session.accessGeneration)).toBe(false);
    await database.delete(schema.rateLimit);
    const refused = await googleCallback(auth, claims);
    expect(refused.headers.get("location")).toContain("/sign-in?error=");
    expect(cookieHeader(refused)).not.toContain("session_token");
    const deliveredBefore = links.length;
    expect((await auth.handler(request(email, "192.0.2.104"))).status).toBe(200);
    expect(links).toHaveLength(deliveredBefore);
    const newGeneration = randomUUID();
    await database.update(schema.userAccess).set({ enabled: true, generation: newGeneration }).where(eq(schema.userAccess.email, email));
    await database.delete(schema.rateLimit);
    const restored = await googleCallback(auth, claims);
    expect(cookieHeader(restored)).toContain("session_token");
    expect(await canUseSession(googleConfig, database, email, session.accessGeneration)).toBe(false);
    expect(await database.select().from(schema.session)).toEqual(expect.arrayContaining([expect.objectContaining({ userId: users[0].id, accessGeneration: newGeneration })]));
    expect(await database.select().from(schema.user)).toHaveLength(1);
    await auth.handler(request(email, "192.0.2.103"));
    const emailSignIn = await auth.handler(new Request(links.at(-1)!));
    expect(cookieHeader(emailSignIn)).toContain("session_token");
    expect(await database.select().from(schema.user)).toHaveLength(1);
  });
  it.each(["never invited", "cancelled", "unverified"])("refuses Google first sign-in when %s", async (reason) => {
    const email = "invitee@example.invalid";
    if (reason !== "never invited") {
      await database.insert(schema.userAccess).values({ email, generation: randomUUID() });
    }
    if (reason === "cancelled") {
      await database.delete(schema.userAccess).where(eq(schema.userAccess.email, email));
    }
    const auth = betterAuth(createAuthOptions(googleConfig, database, async () => {}));
    const response = await googleCallback(auth, { ...ownerClaims, email, email_verified: reason !== "unverified" });
    expect(response.headers.get("location")).toContain("/sign-in?error=");
    expect(cookieHeader(response)).not.toContain("session_token");
    expect(await database.select().from(schema.user)).toHaveLength(0);
    expect(await database.select().from(schema.session)).toHaveLength(0);
  });
  it("rolls back Google user creation when the account write fails and leaves the invitation cancellable", async () => {
    const email = "invitee@example.invalid";
    expect(await changeUserAccess(googleConfig, email, "invite")).toEqual({ ok: true });
    // A single-connection pool also ensures the hooks do not borrow another
    // connection while Better Auth holds the provisioning transaction open.
    const singlePool = new Pool({ connectionString: databaseUrl, max: 1, connectionTimeoutMillis: 1000 });
    let attempted = false;
    let response: Response;
    try {
      const options = createAuthOptions(googleConfig, drizzle(singlePool, { schema }), async () => {});
      const before = options.databaseHooks.account.create.before;
      options.databaseHooks.account.create.before = async (account) => {
        const result = await before(account);
        if (!result) throw new Error("Expected Google account hook");
        attempted = true;
        // A nonexistent user ID forces the account insert to fail its foreign key.
        return { data: { ...result.data, userId: "synthetic-missing-user" } };
      };
      response = await googleCallback(betterAuth(options), { ...ownerClaims, email });
    } finally {
      await singlePool.end();
    }
    expect(attempted).toBe(true);
    expect(response.headers.get("location")).toContain("/sign-in?error=");
    expect(cookieHeader(response)).not.toContain("session_token");
    expect(await database.select().from(schema.user)).toHaveLength(0);
    expect(await database.select().from(schema.account)).toHaveLength(0);
    expect(await database.select().from(schema.session)).toHaveLength(0);
    expect(await changeUserAccess(googleConfig, email, "cancel")).toEqual({ ok: true });
    expect(await getEmailAccess(googleConfig, database, email)).toBeNull();
  });
  it("refuses Google user creation when cancellation wins the locked recheck", async () => {
    const email = "invitee@example.invalid";
    await database.insert(schema.userAccess).values({ email, generation: randomUUID() });
    const options = createAuthOptions(googleConfig, database, async () => {});
    const before = options.databaseHooks.user.create.before;
    let cancelled = false;
    options.databaseHooks.user.create.before = async (user, context) => {
      const result = await before(user, context);
      await database.transaction(async (tx) => {
        await lockEmailAccess(tx, email);
        await tx.delete(schema.userAccess).where(eq(schema.userAccess.email, email));
      });
      cancelled = true;
      return result;
    };
    const response = await googleCallback(betterAuth(options), { ...ownerClaims, email });
    expect(cancelled).toBe(true);
    expect(response.headers.get("location")).toContain("/sign-in?error=");
    expect(cookieHeader(response)).not.toContain("session_token");
    expect(await database.select().from(schema.user)).toHaveLength(0);
    expect(await database.select().from(schema.session)).toHaveLength(0);
  });
  it("refuses a verified email when no owner exists and does not create a user", async () => {
    const auth = betterAuth(createAuthOptions(googleConfig, database, async () => {}));
    const response = await googleCallback(auth, ownerClaims);
    expect(response.headers.get("location")).toContain("/sign-in?error=");
    expect(await database.select().from(schema.user)).toHaveLength(0);
    expect(await database.select().from(schema.session)).toHaveLength(0);
  });
  it("refuses empty allowlists and cancellation without logging sensitive provider data", async () => {
    await createOwner();
    const auth = betterAuth(createAuthOptions(parseServerConfig({ ...environment, ...googleSettings }), database, async () => {}));
    for (const cancelled of [false, true]) {
      const response = await googleCallback(auth, ownerClaims, cancelled);
      expect(response.headers.get("location")).toContain("/sign-in?error=");
      expect(await database.select().from(schema.session)).toHaveLength(0);
    }
  });
  it("refuses a token exchange failure without logging provider error text", async () => {
    await createOwner();
    const auth = betterAuth(createAuthOptions(googleConfig, database, async () => {}));
    const response = await googleCallback(auth, ownerClaims, false, true);
    expect(response.headers.get("location")).toContain("/sign-in?error=");
    expect(await database.select().from(schema.session)).toHaveLength(0);
    expect(await database.select().from(schema.user)).toHaveLength(1);
  });
  it.each([
    { GOOGLE_CLIENT_ID: undefined }, { GOOGLE_CLIENT_ID: "" },
    { GOOGLE_CLIENT_SECRET: undefined }, { GOOGLE_CLIENT_SECRET: "" },
  ])("refuses Google start with incomplete configuration %j", async (missing) => {
    const auth = betterAuth(createAuthOptions(parseServerConfig({ ...environment, ...googleSettings, ...missing }), database, async () => {}));
    expect((await auth.handler(googleStart())).status).toBeGreaterThanOrEqual(400);
  });
  it.each([
    ["/link-social", "POST", { provider: "google" }],
    ["/get-access-token", "POST", { accountId: "synthetic-account" }],
    ["/refresh-token", "POST", { accountId: "synthetic-account" }],
    ["/account-info?accountId=synthetic-account", "GET", undefined],
    ["/unlink-account", "POST", { accountId: "synthetic-account" }],
  ] as const)("does not expose provider management at %s (%s)", async (path, method, body) => {
    const options = createAuthOptions(googleConfig, database, async () => {});
    const auth = betterAuth(options);
    const enabled = betterAuth({ ...options, disabledPaths: [] });
    const managementRequest = () => new Request(googleOrigin + "/api/auth" + path, {
      method, headers: { "content-type": "application/json", origin: googleOrigin },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect((await enabled.handler(managementRequest())).status).not.toBe(404);
    expect((await auth.handler(managementRequest())).status).toBe(404);
  });
  it.each([{ scopes: ["https://www.googleapis.com/auth/drive"] }, { additionalParams: { prompt: "none" } },
    { requestSignUp: true }, { idToken: { token: "synthetic" } }])("refuses alternate Google start arguments %j", async (extra) => {
    const auth = betterAuth(createAuthOptions(googleConfig, database, async () => {}));
    expect((await auth.handler(googleStart(extra))).status).toBe(400);
  });
});
