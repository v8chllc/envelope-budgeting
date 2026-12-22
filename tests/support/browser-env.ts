import { randomBytes } from "node:crypto";

export const browserOrigin = "http://127.0.0.1:3100";
export const browserEmail = "owner@example.invalid";

export function syntheticServerEnv(databaseUrl: string): Record<string, string> & { NODE_ENV: "development" } {
  return {
    NODE_ENV: "development",
    DATABASE_URL: databaseUrl,
    BETTER_AUTH_URL: browserOrigin,
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    AUTH_EMAIL_ALLOWLIST: browserEmail,
    MAIL_FROM_EMAIL: "login@example.invalid",
    MAIL_DELIVERY: "mailpit",
    MAILPIT_SMTP_HOST: "127.0.0.1",
    MAILPIT_SMTP_PORT: "1025",
    RESEND_API_KEY: "",
    NEXT_TELEMETRY_DISABLED: "1",
  };
}
