import { expect, test } from "@playwright/test";
import { browserEmail, browserOrigin } from "../support/browser-env";

const mailpit = "http://127.0.0.1:8025";
type Message = { ID: string; To: { Address: string }[] };

async function messages(): Promise<Message[]> {
  const response = await fetch(`${mailpit}/api/v1/messages`);
  if (!response.ok) throw new Error("Unable to read local Mailpit inbox.");
  return (await response.json()).messages ?? [];
}

test("sign in through Mailpit", async ({ page }) => {
  const previous = new Set((await messages()).map((message) => message.ID));
  await page.goto("/sign-in");
  await page.getByLabel("Email address").fill(browserEmail);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("status")).toContainText("check your inbox");
  let id: string | undefined;
  await expect.poll(async () => {
    id = (await messages()).find((message) => !previous.has(message.ID)
      && message.To.some((recipient) => recipient.Address === browserEmail))?.ID;
    return Boolean(id);
  }, { timeout: 15_000 }).toBe(true);

  const response = await fetch(`${mailpit}/api/v1/message/${encodeURIComponent(id!)}`);
  if (!response.ok) throw new Error("Unable to read local sign-in message.");
  const message = await response.json();
  // Keep the message and its one-time credentials out of assertion output.
  try {
    const link = new URL(message.Text.match(/https?:\/\/[^\s]+/)?.[0]);
    if (link.origin !== browserOrigin || link.pathname !== "/api/auth/magic-link/verify") {
      throw new Error("Unexpected link target.");
    }
    await page.goto(link.href);
  } catch {
    throw new Error("Unable to redeem local Mailpit sign-in link.");
  }
  await expect(page.getByRole("heading", { name: "Cards", exact: true })).toBeVisible();
  await page.context().storageState({ path: "playwright/.auth/user.json" });
});
