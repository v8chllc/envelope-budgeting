import { describe, expect, it } from "vitest";
import { googleSignInAvailable, isOwnerEmail, parseServerConfig } from "./config";

const local = {
  NODE_ENV: "test", DATABASE_URL: "postgresql://local:local@127.0.0.1:54330/envelope_budgeting_test",
  BETTER_AUTH_URL: "http://localhost:3000", BETTER_AUTH_SECRET: "synthetic-only-secret-with-at-least-32-characters",
  MAIL_FROM_EMAIL: "login@example.invalid", MAIL_DELIVERY: "mailpit", MAILPIT_SMTP_HOST: "127.0.0.1", MAILPIT_SMTP_PORT: "1025",
};
const production = { ...local, NODE_ENV: "production", BETTER_AUTH_URL: "https://app.example.invalid", MAIL_DELIVERY: "resend", RESEND_API_KEY: "synthetic-provider-key" };

describe("fail-closed server configuration", () => {
  it.each([undefined, "", "   "])("admits nobody with allowlist %j", (value) => {
    expect(isOwnerEmail(parseServerConfig({ ...local, OWNER_EMAILS: value }), "owner@example.invalid")).toBe(false);
  });
  it("does not read the superseded environment setting", () => {
    expect(isOwnerEmail(parseServerConfig({ ...local, AUTH_EMAIL_ALLOWLIST: "owner@example.invalid" }), "owner@example.invalid")).toBe(false);
  });
  it("normalizes exact addresses and rejects every wildcard or malformed entry", () => {
    const config = parseServerConfig({ ...local, OWNER_EMAILS: " Owner@Example.Invalid , second@example.com " });
    expect(isOwnerEmail(config, "OWNER@example.invalid")).toBe(true);
    expect(isOwnerEmail(config, "second@example.com")).toBe(true);
    expect(isOwnerEmail(config, "other@example.invalid")).toBe(false);
    expect(isOwnerEmail(config, "not an address")).toBe(false);
    for (const entry of ["*", "*,owner@example.invalid", "invalid", "owner@example.invalid,", "owner@example.invalid,invalid"]) {
      expect(() => parseServerConfig({ ...local, OWNER_EMAILS: entry })).toThrow(/^Invalid server configuration$/);
    }
  });
  it("requires a sufficiently long non-placeholder secret", () => {
    for (const value of [undefined, "", "short", "replace-with-a-random-secret-at-least-32-characters", "                                "]) {
      expect(() => parseServerConfig({ ...local, BETTER_AUTH_SECRET: value })).toThrow(/^Invalid server configuration$/);
    }
  });
  it("enforces production HTTPS and Resend with a nonempty key", () => {
    expect(parseServerConfig(production).MAIL_DELIVERY).toBe("resend");
    for (const change of [{ BETTER_AUTH_URL: "http://app.example.invalid" }, { MAIL_DELIVERY: "mailpit" }, { RESEND_API_KEY: undefined }, { RESEND_API_KEY: "" }, { RESEND_API_KEY: "   " }]) {
      expect(() => parseServerConfig({ ...production, ...change })).toThrow(/^Invalid server configuration$/);
    }
  });
  it.each([undefined, "", "   "])("leaves Google unavailable with either credential %j", (missing) => {
    expect(googleSignInAvailable(parseServerConfig({ ...local, GOOGLE_CLIENT_ID: missing, GOOGLE_CLIENT_SECRET: "synthetic" }))).toBe(false);
    expect(googleSignInAvailable(parseServerConfig({ ...local, GOOGLE_CLIENT_ID: "synthetic", GOOGLE_CLIENT_SECRET: missing }))).toBe(false);
    expect(googleSignInAvailable(parseServerConfig({ ...local, GOOGLE_CLIENT_ID: "synthetic", GOOGLE_CLIENT_SECRET: "synthetic" }))).toBe(true);
  });
  it("enforces local loopback HTTP and Mailpit host and port", () => {
    for (const host of ["localhost", "127.0.0.1", "::1"]) expect(parseServerConfig({ ...local, MAILPIT_SMTP_HOST: host }).MAIL_DELIVERY).toBe("mailpit");
    for (const url of ["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"]) expect(parseServerConfig({ ...local, BETTER_AUTH_URL: url }).BETTER_AUTH_URL).toBe(url);
    for (const change of [{ BETTER_AUTH_URL: "https://localhost:3000" }, { BETTER_AUTH_URL: "http://remote.example.invalid" }, { MAIL_DELIVERY: "resend" }, { MAILPIT_SMTP_HOST: "remote.example.invalid" }, { MAILPIT_SMTP_HOST: undefined }, { MAILPIT_SMTP_PORT: undefined }, { MAILPIT_SMTP_PORT: "0" }, { MAILPIT_SMTP_PORT: "65536" }]) {
      expect(() => parseServerConfig({ ...local, ...change })).toThrow(/^Invalid server configuration$/);
    }
  });
  it.each(["http://localhost:3000?", "http://localhost:3000#"])("rejects an empty URL delimiter in %s", (value) => {
    expect(() => parseServerConfig({ ...local, BETTER_AUTH_URL: value })).toThrow(/^Invalid server configuration$/);
  });
  it("never includes rejected values in configuration errors", () => {
    for (const change of [{ DATABASE_URL: "private-database-marker" }, { BETTER_AUTH_URL: "private-app-marker" }, { MAIL_FROM_EMAIL: "private-sender-marker" }, { BETTER_AUTH_SECRET: "private-secret-marker" }, { OWNER_EMAILS: "private-address-marker" }, { BETTER_AUTH_URL: "http://user:private@localhost:3000/path" }]) {
      expect(() => parseServerConfig({ ...local, ...change })).toThrow(/^Invalid server configuration$/);
    }
  });
});
