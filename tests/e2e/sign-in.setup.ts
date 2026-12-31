import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import { localTestDatabaseUrl } from "../support/local-test-db";
import { browserEmail, browserOrigin, mailpitOrigin, syntheticServerEnv } from "../support/browser-env";

// Authentication and MCP setup pages contain one-time credentials.
test.use({ screenshot: "off", trace: "off", video: "off" });

type Message = { ID: string; To: { Address: string }[] };

async function messages(): Promise<Message[]> {
  const response = await fetch(`${mailpitOrigin}/api/v1/messages`);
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

async function signInThroughMailpit(page: Page) {
  const previous = new Set((await messages()).map((message) => message.ID));
  await page.goto("/sign-in");
  await page.getByLabel("Email address").fill(browserEmail);
  await page.getByLabel("Email address").press("Tab");
  const emailButton = page.getByRole("button", { name: "Email me a sign-in link" });
  await expect(emailButton).toBeFocused();
  await emailButton.press("Enter");
  await expect(page.getByRole("status")).toContainText("check your inbox");
  let id: string | undefined;
  await expect.poll(async () => {
    id = (await messages()).find((message) => !previous.has(message.ID)
      && message.To.some((recipient) => recipient.Address === browserEmail))?.ID;
    return Boolean(id);
  }, { timeout: 15_000 }).toBe(true);

  const response = await fetch(`${mailpitOrigin}/api/v1/message/${encodeURIComponent(id!)}`);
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
}

test("Google and email sign-in are keyboard accessible at desktop and phone widths", async ({ page }) => {
  // The browser may reach the real local auth start, but never the real provider.
  await page.route("https://accounts.google.com/**", async (route) => {
    await route.fulfill({ status: 200, body: "Synthetic Google account chooser", contentType: "text/plain" });
  });
  for (const viewport of [{ width: 1280, height: 832 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/sign-in?error=synthetic-provider-error");
    const google = page.getByRole("button", { name: "Continue with Google" });
    const email = page.getByLabel("Email address");
    const sendLink = page.getByRole("button", { name: "Email me a sign-in link" });
    await expect(page.getByRole("region", { name: "Sign in" }).getByRole("alert")).toHaveText("We could not sign you in. Try again, or use a sign-in link.");
    await expect(google).toBeVisible();
    await expect(email).toBeVisible();
    await expect(sendLink).toBeVisible();
    await google.focus();
    await google.press("Tab");
    await expect(email).toBeFocused();
    await email.press("Tab");
    await expect(sendLink).toBeFocused();
    await sendLink.press("Shift+Tab");
    await email.press("Shift+Tab");
    await expect(google).toBeFocused();
    await google.press("Enter");
    await expect(page.getByText("Synthetic Google account chooser")).toBeVisible();
  }
});

test("sign in through Mailpit with a seeded key", async ({ page }) => {
  const sessionsBefore = await demoOwnerSessionCount();
  await signInThroughMailpit(page);
  await expect(page.getByRole("heading", { name: "Budget", exact: true })).toBeVisible();
  expect(await demoOwnerSessionCount()).toBeGreaterThan(sessionsBefore);
  await page.context().storageState({ path: "playwright/.auth/user.json" });
});

async function seedWithoutKey() {
  try {
    const databaseUrl = localTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    await promisify(execFile)(process.execPath, ["--conditions=react-server", "--import", "tsx", "scripts/seed-demo.mts", "--without-key"], {
      env: syntheticServerEnv(databaseUrl),
    });
  } catch {
    throw new Error("Unable to seed a keyless demo budget.");
  }
}

async function ageDemoOwnerKey() {
  const pool = new Pool({ connectionString: localTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
  try {
    const result = await pool.query(`
      UPDATE mcp_key SET created_at = '2000-01-01T00:00:00Z'
      WHERE user_id = (SELECT id FROM "user" WHERE email = $1)
    `, [browserEmail]);
    expect(result.rowCount).toBe(1);
  } finally {
    await pool.end();
  }
}

async function visibleKey(page: Page) {
  // The key stays in ephemeral test memory. Never include it in matcher diagnostics.
  const key = await page.evaluate(() => document.querySelector("code")?.textContent ?? "");
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("Expected a newly generated key.");
  const commandMatches = await page.evaluate(() => {
    const key = document.querySelector("code")?.textContent;
    const command = document.querySelector("pre")?.textContent;
    return Boolean(key && command?.includes("/api/mcp") && command.includes("Authorization: Bearer " + key));
  });
  expect(commandMatches).toBe(true);
  return key;
}

test("onboards a keyless owner, replaces the key once, and returns to Budget", async ({ browser }) => {
  await seedWithoutKey();
  const context = await browser.newContext({ baseURL: browserOrigin });
  const page = await context.newPage();
  let stage = "sign-in";
  try {
    await signInThroughMailpit(page);
    await expect(page.getByRole("heading", { name: "Connect Claude to your budget" })).toBeVisible();
    await page.goto("/settings/claude");
    await expect(page).toHaveURL(browserOrigin + "/onboarding");
    stage = "creation";
    await page.getByRole("button", { name: "Create key" }).click();
    await expect(page.getByRole("heading", { name: "Copy your key now" })).toBeVisible();
    const first = await visibleKey(page);
    await page.getByRole("button", { name: "I’ve saved my key" }).click();
    await expect(page.getByRole("heading", { name: "Your key is ready" })).toBeVisible();
    expect(await page.evaluate(() => !document.querySelector("code") && !document.querySelector("pre"))).toBe(true);
    await page.getByRole("button", { name: "Go to Budget" }).click();
    await expect(page.getByRole("heading", { name: "Budget", exact: true })).toBeVisible();
    stage = "onboarding history";
    await page.goBack();
    await expect(page).toHaveURL(browserOrigin + "/");
    await expect(page.getByRole("heading", { name: "Budget", exact: true })).toBeVisible();

    stage = "replacement";
    // Make the old credential's dates distinguishable from the replacement.
    await ageDemoOwnerKey();
    const historyResponse = await fetch(browserOrigin + "/api/mcp", { headers: { Authorization: "Bearer " + first } });
    expect(historyResponse.status).toBe(405);
    await page.goto("/settings/claude");
    await expect(page.getByRole("heading", { name: "MCP key" })).toBeVisible();
    expect(await page.getByText("Not used yet", { exact: true }).count()).toBe(0);
    const oldCreationDate = await page.evaluate(() => {
      const label = [...document.querySelectorAll("dt")].find(dt => dt.textContent === "Created");
      return label?.nextElementSibling?.textContent;
    });
    await page.getByRole("button", { name: "Replace key", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Replace your MCP key?" })).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).not.toBeVisible();
    await page.getByRole("button", { name: "Replace key", exact: true }).click();
    await dialog.getByRole("button", { name: "Replace key", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Copy your new key now" })).toBeVisible();
    const replacement = await visibleKey(page);
    expect(replacement !== first).toBe(true);
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("heading", { name: "MCP key" })).toBeVisible();
    expect(await page.evaluate(() => !document.querySelector("code") && !document.querySelector("pre"))).toBe(true);

    stage = "replacement history";
    await expect(page.getByText("Not used yet", { exact: true })).toBeVisible();
    const creationDate = await page.evaluate(() => {
      const label = [...document.querySelectorAll("dt")].find(dt => dt.textContent === "Created");
      return label?.nextElementSibling?.textContent;
    });
    expect(Boolean(creationDate) && creationDate !== oldCreationDate).toBe(true);
    await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Categories" }).click();
    await expect(page).toHaveURL(browserOrigin + "/settings/categories");
    await page.goBack();
    await expect(page.getByRole("heading", { name: "MCP key" })).toBeVisible();
    await expect(page.getByText("Not used yet", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => {
      const label = [...document.querySelectorAll("dt")].find(dt => dt.textContent === "Created");
      return label?.nextElementSibling?.textContent;
    }) === creationDate).toBe(true);
    expect(await page.evaluate(() => !document.querySelector("code") && !document.querySelector("pre"))).toBe(true);

    stage = "reload";
    await page.getByRole("button", { name: "Replace key", exact: true }).click();
    await dialog.getByRole("button", { name: "Replace key", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Copy your new key now" })).toBeVisible();
    await visibleKey(page);
    await page.reload();
    await expect(page.getByRole("heading", { name: "MCP key" })).toBeVisible();
    expect(await page.evaluate(() => !document.querySelector("code") && !document.querySelector("pre"))).toBe(true);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Budget", exact: true })).toBeVisible();
    await context.storageState({ path: "playwright/.auth/user.json" });
  } catch {
    throw new Error("Keyless onboarding browser journey failed during " + stage + ".");
  } finally {
    // Close sensitive pages even on failure before Playwright collects artifacts.
    await context.close();
  }
});
