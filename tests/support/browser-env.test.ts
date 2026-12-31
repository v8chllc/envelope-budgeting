import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("keeps the standard local browser and Mailpit ports by default", async () => {
  vi.stubEnv("E2E_APP_PORT", undefined);
  vi.stubEnv("E2E_MAILPIT_SMTP_PORT", undefined);
  vi.stubEnv("E2E_MAILPIT_HTTP_PORT", undefined);
  const { browserOrigin, mailpitOrigin, syntheticServerEnv } = await import("./browser-env");
  expect(browserOrigin).toBe("http://127.0.0.1:3100");
  expect(mailpitOrigin).toBe("http://127.0.0.1:8025");
  expect(syntheticServerEnv("synthetic").MAILPIT_SMTP_PORT).toBe("1025");
});

it("uses validated opt-in ports on loopback for each browser service", async () => {
  vi.stubEnv("E2E_APP_PORT", "3153");
  vi.stubEnv("E2E_MAILPIT_SMTP_PORT", "1153");
  vi.stubEnv("E2E_MAILPIT_HTTP_PORT", "8153");
  const { browserPort, browserOrigin, mailpitOrigin, syntheticServerEnv } = await import("./browser-env");
  expect(browserPort).toBe("3153");
  expect(browserOrigin).toBe("http://127.0.0.1:3153");
  expect(mailpitOrigin).toBe("http://127.0.0.1:8153");
  const { BETTER_AUTH_URL, MAILPIT_SMTP_HOST, MAILPIT_SMTP_PORT } = syntheticServerEnv("synthetic");
  expect(BETTER_AUTH_URL).toBe(browserOrigin);
  expect(MAILPIT_SMTP_HOST).toBe("127.0.0.1");
  expect(MAILPIT_SMTP_PORT).toBe("1153");
});

it.each(["0", "65536", "3100 --hostname example.invalid", ""])("rejects an invalid browser port", async (port) => {
  vi.stubEnv("E2E_APP_PORT", port);
  await expect(import("./browser-env")).rejects.toThrow("E2E_APP_PORT must be a valid TCP port.");
});

it("normalizes the default HTTP port for magic-link origin checks", async () => {
  vi.stubEnv("E2E_APP_PORT", "80");
  const { browserPort, browserOrigin, syntheticServerEnv } = await import("./browser-env");
  expect(browserPort).toBe("80");
  expect(browserOrigin).toBe("http://127.0.0.1");
  expect(new URL("http://127.0.0.1:80/api/auth/magic-link/verify").origin).toBe(browserOrigin);
  expect(syntheticServerEnv("synthetic").BETTER_AUTH_URL).toBe(browserOrigin);
});
