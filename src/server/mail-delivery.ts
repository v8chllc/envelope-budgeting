import nodemailer from "nodemailer";
import { Resend } from "resend";

import type { ServerConfig } from "./config";

/** Deliver one sign-in or invitation URL through the configured server-only mail adapter. */
export function createMailDelivery(config: ServerConfig, kind: "sign-in" | "invitation" = "sign-in"): (email: string, url: string) => Promise<void> {
  const subject = kind === "invitation" ? "You’re invited to Envelope Budgeting" : "Sign in to Envelope Budgeting";
  const text = (url: string) => kind === "invitation"
    ? `You’re invited to Envelope Budgeting. Open this page to request a sign-in link: ${url}`
    : `Open this link to sign in: ${url}`;
  const failure = kind === "invitation" ? "Invitation delivery failed" : "Magic-link delivery failed";
  if (config.MAIL_DELIVERY === "mailpit") {
    const transport = nodemailer.createTransport({
      host: config.MAILPIT_SMTP_HOST,
      port: config.MAILPIT_SMTP_PORT,
      secure: false,
      ignoreTLS: true,
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 5000,
    });
    return async (email, url) => {
      try {
        await transport.sendMail({ from: config.MAIL_FROM_EMAIL, to: email, subject, text: text(url) });
      } catch {
        throw new Error(failure);
      }
    };
  }

  const resend = new Resend(config.RESEND_API_KEY);
  return async (email, url) => {
    try {
      const { error } = await resend.emails.send({
        from: config.MAIL_FROM_EMAIL,
        to: email,
        subject,
        text: text(url),
      });
      if (error) throw new Error("Resend rejected delivery");
    } catch {
      throw new Error(failure);
    }
  };
}
