import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { localTestDatabaseUrl } from "../support/local-test-db";
import { browserEmail, browserOrigin } from "../support/browser-env";

const mailpit = "http://127.0.0.1:8025";
type Message = { ID: string; To: { Address: string }[] };

async function messages(): Promise<Message[]> {
  const response = await fetch(`${mailpit}/api/v1/messages`);
  if (!response.ok) throw new Error("Unable to read local Mailpit inbox.");
  return (await response.json()).messages ?? [];
}

async function demoOwnerSessionCount() {
  const pool = new Pool({ connectionString: localTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
  try {
    const result = await pool.query<{ count: number }>(`
      select count(session.id)::int as count
      from "user" left join session on session.user_id = "user".id
      where "user".email = $1 group by "user".id
    `, [browserEmail]);
    if (result.rowCount !== 1) throw new Error("Missing synthetic demo owner.");
    return result.rows[0].count;
  } finally {
    await pool.end();
  }
}

test("sign in through Mailpit", async ({ page }) => {
  const sessionsBefore = await demoOwnerSessionCount();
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
  expect(await demoOwnerSessionCount()).toBeGreaterThan(sessionsBefore);
  await page.context().storageState({ path: "playwright/.auth/user.json" });
});
