import { expect, test, type Locator, type Page } from "@playwright/test";
import { Pool } from "pg";
import { browserOrigin, mailpitOrigin, browserEmail } from "../support/browser-env";
import { localTestDatabaseUrl } from "../support/local-test-db";

test.use({ screenshot: "off", trace: "off", video: "off" });

type Message = { ID: string; To: { Address: string }[] };
const active = "journey-active@example.invalid";
const invited = "journey-invited@example.invalid";
const off = "journey-off@example.invalid";
const addresses = [active, invited, off];

async function messages(): Promise<Message[]> {
  const response = await fetch(`${mailpitOrigin}/api/v1/messages`);
  if (!response.ok) throw new Error("Unable to read local Mailpit inbox.");
  return (await response.json()).messages ?? [];
}

async function nextMail(email: string, previous: Set<string>, path: string) {
  let id: string | undefined;
  await expect.poll(async () => {
    id = (await messages()).find(message => !previous.has(message.ID)
      && message.To.some(recipient => recipient.Address === email))?.ID;
    return Boolean(id);
  }, { timeout: 15_000 }).toBe(true);
  try {
    const response = await fetch(`${mailpitOrigin}/api/v1/message/${encodeURIComponent(id!)}`);
    if (!response.ok) throw new Error("Missing message.");
    const message = await response.json();
    const url = new URL(message.Text.match(/https?:\/\/[^\s]+/)?.[0]);
    if (url.origin !== browserOrigin || url.pathname !== path || (path === "/sign-in" && url.search)) throw new Error("Unexpected link.");
    return url;
  } catch {
    throw new Error("Unexpected local mail content.");
  }
}

async function keyboardPress(button: Locator) {
  await button.focus();
  await expect(button).toBeFocused();
  await button.press("Enter");
}

function row(page: Page, email: string) {
  return page.getByRole("row").filter({ hasText: email });
}

async function invite(page: Page, email: string) {
  const previous = new Set((await messages()).map(message => message.ID));
  await keyboardPress(page.getByRole("button", { name: "Invite someone" }));
  await page.getByLabel("Email address").fill(email);
  await keyboardPress(page.getByRole("button", { name: "Send invitation" }));
  await expect(row(page, email)).toContainText("Invited");
  return nextMail(email, previous, "/sign-in");
}

async function signInAndOnboard(page: Page, email: string, invitation: URL) {
  const previous = new Set((await messages()).map(message => message.ID));
  page.setDefaultTimeout(10_000);
  page.setDefaultNavigationTimeout(15_000);
  await page.goto(invitation.href);
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("status")).toContainText("check your inbox");
  const link = await nextMail(email, previous, "/api/auth/magic-link/verify");
  try {
    await page.goto(link.href);
    await expect(page.getByRole("heading", { name: "Connect Claude to your budget" })).toBeVisible();
    // A non-owner cannot use the management page even before onboarding.
    const response = await page.goto("/settings/users");
    expect(response?.status()).toBe(404);
    await page.goto("/onboarding");
    await page.getByRole("button", { name: "Create key" }).click();
    await expect(page.getByRole("heading", { name: "Copy your key now" })).toBeVisible();
    await page.getByRole("button", { name: "I’ve saved my key" }).click();
    await page.getByRole("button", { name: "Go to Budget" }).click();
    await expect(page.getByRole("heading", { name: "No envelopes yet" })).toBeVisible();
    await page.goto("/settings/categories");
    await expect(page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Users" })).toHaveCount(0);
    expect((await page.goto("/settings/users"))?.status()).toBe(404);
  } catch {
    throw new Error("Invited user onboarding or access check failed.");
  }
}

async function cleanUsers() {
  const pool = new Pool({ connectionString: localTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
  try {
    await pool.query('delete from "user_access" where email = any($1)', [addresses]);
    await pool.query('delete from "user" where email = any($1)', [addresses]);
  } finally { await pool.end(); }
}

async function checkActions(page: Page, email: string, status: string, buttons: string[]) {
  const person = row(page, email);
  await expect(person.getByText(status, { exact: true })).toBeVisible();
  await expect(person.getByRole("button")).toHaveText(buttons);
}

test("invites through the real mailbox, shows every status at desktop and phone widths, and operates from the keyboard", async ({ page, browser }) => {
  await cleanUsers();
  const activeContext = await browser.newContext({ baseURL: browserOrigin, storageState: { cookies: [], origins: [] } });
  const offContext = await browser.newContext({ baseURL: browserOrigin, storageState: { cookies: [], origins: [] } });
  let stage = "open owner page";
  try {
    await page.goto("/settings/categories");
    await keyboardPress(page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Users" }));
    await expect(page).toHaveURL(/\/settings\/users$/);
    stage = "check desktop Settings frame";
    await page.setViewportSize({ width: 1280, height: 832 });
    const frame = await page.locator("main").evaluate((main) => {
      const { left, right, width } = main.getBoundingClientRect();
      return { width, marginDifference: Math.abs(left - (innerWidth - right)) };
    });
    expect(frame.width).toBeLessThanOrEqual(1152);
    expect(frame.marginDifference).toBeLessThanOrEqual(1);
    stage = "invite three people";
    const initial = await invite(page, active);
    const other = await invite(page, off);
    await invite(page, invited);
    stage = "open invited browsers";
    const activePage = await activeContext.newPage();
    const offPage = await offContext.newPage();
    stage = "active user onboarding";
    await signInAndOnboard(activePage, active, initial);
    stage = "off user onboarding";
    await signInAndOnboard(offPage, off, other);
    stage = "disable confirmation";
    await page.reload();
    await keyboardPress(row(page, off).getByRole("button", { name: "Turn off access" }));
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Their budget is kept");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel" }).press("Enter");
    await expect(dialog).not.toBeVisible();
    await expect(row(page, off).getByRole("button", { name: "Turn off access" })).toBeFocused();
    await keyboardPress(row(page, off).getByRole("button", { name: "Turn off access" }));
    await keyboardPress(dialog.getByRole("button", { name: "Turn off access" }));
    await expect(row(page, off)).toContainText("Off");

    stage = "check status actions";
    for (const viewport of [{ width: 1280, height: 832 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await checkActions(page, browserEmail, "Owner", []);
      await checkActions(page, active, "Active", ["Turn off access"]);
      await checkActions(page, invited, "Invited", ["Send again", "Cancel invitation"]);
      await checkActions(page, off, "Off", ["Turn on access"]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    stage = "retry and cancel invitation, enable user";
    const previous = new Set((await messages()).map(message => message.ID));
    await keyboardPress(row(page, invited).getByRole("button", { name: "Send again" }));
    await nextMail(invited, previous, "/sign-in");
    await keyboardPress(row(page, invited).getByRole("button", { name: "Cancel invitation" }));
    await expect(row(page, invited)).toHaveCount(0);
    await keyboardPress(row(page, off).getByRole("button", { name: "Turn on access" }));
    await checkActions(page, off, "Active", ["Turn off access"]);
  } catch {
    throw new Error("Users keyboard journey failed during " + stage + ".");
  } finally {
    await Promise.allSettled([activeContext.close(), offContext.close()]);
    await cleanUsers();
  }
});
