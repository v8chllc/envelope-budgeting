import { createHash } from "node:crypto";
import { betterAuth } from "better-auth";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import * as schema from "../db/schema";
import { createAuthOptions } from "./auth-options";
import { parseServerConfig } from "./config";

const databaseUrl = localTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const pool = new Pool({ connectionString: databaseUrl });
const database = drizzle(pool, { schema });
const environment = {
  NODE_ENV: "test", DATABASE_URL: databaseUrl,
  BETTER_AUTH_URL: "http://localhost:3000", BETTER_AUTH_SECRET: "synthetic-integration-secret-at-least-32-characters",
  MAIL_FROM_EMAIL: "login@example.invalid", MAIL_DELIVERY: "mailpit", MAILPIT_SMTP_HOST: "127.0.0.1", MAILPIT_SMTP_PORT: "1025",
};
const config = parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "owner@example.invalid" });
function request(email: string, ip: string) {
  return new Request("http://localhost:3000/api/auth/sign-in/magic-link", {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000", "x-forwarded-for": ip },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
}
const observe = async (response: Response) => ({ status: response.status, headers: [...response.headers].sort(), body: await response.text() });
beforeEach(async () => { await pool.query('TRUNCATE "session", "account", "user", "verification", "rate_limit" CASCADE'); });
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
  it("refuses account creation when a link was issued by another allowlist", async () => {
    const links: string[] = [];
    const issuer = betterAuth(createAuthOptions(parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "other@example.invalid" }), database, async (_email, url) => { links.push(url); }));
    expect((await issuer.handler(request("other@example.invalid", "192.0.2.20"))).status).toBe(200);
    expect(links).toHaveLength(1);
    const restricted = betterAuth(createAuthOptions(config, database, async () => { throw new Error("unexpected delivery"); }));
    const response = await restricted.handler(new Request(links[0], { headers: { "x-forwarded-for": "192.0.2.21" } }));
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(await database.select().from(schema.user).where(eq(schema.user.email, "other@example.invalid"))).toHaveLength(0);
  });
  it("refuses new sessions for an existing account removed from the allowlist", async () => {
    const links: string[] = [];
    const issuer = betterAuth(createAuthOptions(parseServerConfig({ ...environment, AUTH_EMAIL_ALLOWLIST: "other@example.invalid" }), database, async (_email, url) => { links.push(url); }));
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
    const spies = ["error", "warn", "log", "info", "debug"].map((key) => vi.spyOn(console, key as "error").mockImplementation((...values) => { logged.push(values.join(" ")); }));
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
    const urlConfig = parseServerConfig({ ...environment, BETTER_AUTH_URL: "http://localhost:3000\\", AUTH_EMAIL_ALLOWLIST: "owner@example.invalid" });
    const auth = betterAuth(createAuthOptions(urlConfig, database, async () => {}));
    expect((await auth.handler(request("owner@example.invalid", "192.0.2.91"))).status).toBe(200);
  });
  it("suppresses private details in unexpected verification write errors", async () => {
    await pool.query(`CREATE FUNCTION test_verification_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'private-write-marker'; END $$`);
    await pool.query(`CREATE TRIGGER test_verification_failure BEFORE INSERT ON verification FOR EACH ROW EXECUTE FUNCTION test_verification_failure()`);
    const logged: string[] = [];
    const spies = ["error", "warn", "log", "info", "debug"].map((key) => vi.spyOn(console, key as "error").mockImplementation((...values) => { logged.push(values.join(" ")); }));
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
    const spies = ["error", "warn", "log", "info", "debug"].map((key) => vi.spyOn(console, key as "error").mockImplementation((...values) => { logged.push(values.join(" ")); }));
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
