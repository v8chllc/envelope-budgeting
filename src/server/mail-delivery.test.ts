import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ smtp: vi.fn(), resend: vi.fn(), transport: vi.fn() }));
vi.mock("nodemailer", () => ({ default: { createTransport: mocks.transport } }));
vi.mock("resend", () => ({ Resend: class { emails = { send: mocks.resend }; } }));
import { createMailDelivery } from "./mail-delivery";
import { parseServerConfig } from "./config";
const local = {
  NODE_ENV: "test", DATABASE_URL: "postgresql://local:local@127.0.0.1/envelope_budgeting_test",
  BETTER_AUTH_URL: "http://localhost:3000", BETTER_AUTH_SECRET: "synthetic-only-secret-with-at-least-32-characters",
  MAIL_FROM_EMAIL: "login@example.invalid", MAIL_DELIVERY: "mailpit", MAILPIT_SMTP_HOST: "127.0.0.1", MAILPIT_SMTP_PORT: "1025",
};
beforeEach(() => { vi.clearAllMocks(); mocks.transport.mockReturnValue({ sendMail: mocks.smtp }); mocks.smtp.mockResolvedValue({}); mocks.resend.mockResolvedValue({ error: null }); });
it("uses the configured loopback SMTP transport locally", async () => {
  await createMailDelivery(parseServerConfig(local))("owner@example.invalid", "http://localhost:3000/synthetic-link");
  expect(mocks.transport).toHaveBeenCalledWith(expect.objectContaining({ host: "127.0.0.1", port: 1025, secure: false }));
  expect(mocks.smtp).toHaveBeenCalledWith(expect.objectContaining({ to: "owner@example.invalid", from: "login@example.invalid" }));
  expect(mocks.resend).not.toHaveBeenCalled();
});
it("uses Resend in production and sanitizes rejection details", async () => {
  const config = parseServerConfig({ ...local, NODE_ENV: "production", BETTER_AUTH_URL: "https://app.example.invalid", MAIL_DELIVERY: "resend", RESEND_API_KEY: "synthetic-key" });
  const deliver = createMailDelivery(config);
  await deliver("owner@example.invalid", "https://app.example.invalid/synthetic-link");
  expect(mocks.resend).toHaveBeenCalledWith(expect.objectContaining({ to: "owner@example.invalid", from: "login@example.invalid" }));
  expect(mocks.smtp).not.toHaveBeenCalled();
  mocks.resend.mockResolvedValue({ error: { message: "private-provider-detail" } });
  await expect(deliver("owner@example.invalid", "https://app.example.invalid/synthetic-link")).rejects.toThrow(/^Magic-link delivery failed$/);
});
it("sanitizes SMTP delivery exceptions", async () => {
  mocks.smtp.mockRejectedValue(new Error("private SMTP detail"));
  await expect(createMailDelivery(parseServerConfig(local))("owner@example.invalid", "http://localhost:3000/synthetic-link")).rejects.toThrow(/^Magic-link delivery failed$/);
});
