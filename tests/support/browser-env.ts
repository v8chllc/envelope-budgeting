import { randomBytes } from "node:crypto";

function localPort(name: string, fallback: string) {
  const port = process.env[name] ?? fallback;
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw new Error(`${name} must be a valid TCP port.`);
  return port;
}

export const browserPort = localPort("E2E_APP_PORT", "3100");
const smtpPort = localPort("E2E_MAILPIT_SMTP_PORT", "1025");
const mailpitPort = localPort("E2E_MAILPIT_HTTP_PORT", "8025");
export const browserOrigin = new URL(`http://127.0.0.1:${browserPort}`).origin;
export const mailpitOrigin = `http://127.0.0.1:${mailpitPort}`;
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
    MAILPIT_SMTP_PORT: smtpPort,
    RESEND_API_KEY: "",
    GOOGLE_CLIENT_ID: "synthetic-browser-google-client",
    GOOGLE_CLIENT_SECRET: "synthetic-browser-google-secret",
    NEXT_TELEMETRY_DISABLED: "1",
  };
}
