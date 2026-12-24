import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import { localTestDatabaseUrl } from "../support/local-test-db";
import { syntheticServerEnv } from "../support/browser-env";

function summary(page: Page, name: string) {
  return page.getByRole("region", { name, exact: true });
}

async function reseed() {
  await promisify(execFile)(process.execPath, ["--conditions=react-server", "--import", "tsx", "scripts/seed-demo.mts"], {
    env: syntheticServerEnv(localTestDatabaseUrl(process.env.TEST_DATABASE_URL)),
  });
}

test("fills from a tagged deposit, previews all fill states, and sees the changed Budget", async ({ page }) => {
  await reseed();
  try {
    await page.goto("/");
    await expect(page.getByText("$1,526.00", { exact: true })).toBeVisible();
    const supplies = page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "Supplies", exact: true }) });
    await expect(supplies).toContainText("$162.00 of $250.00");
    await page.getByRole("link", { name: "Start a fill" }).click();
    await expect(page.getByRole("heading", { name: "New fill" })).toBeVisible();

    // Start by hand, apply only visible proposals, and retain a typed zero.
    await expect(page.getByLabel("Amount for Supplies")).toHaveValue("0.00");
    await page.getByLabel("Name", { exact: true }).fill("Example manual fill");
    await page.getByLabel("Tag", { exact: true }).selectOption({ label: "biz" });
    await page.getByLabel("Amount for Groceries").fill("0");
    await page.getByRole("button", { name: /Use proposals/ }).click();
    await expect(page.getByLabel("Amount for Groceries")).toHaveValue("0");
    await expect(page.getByLabel("Amount for Supplies")).toHaveValue("41.67");
    await expect(page.getByLabel("Amount for Dining")).toHaveCount(0);
    await expect(summary(page, "Assigned")).toContainText("$41.67");

    // Choose the unused deposit, initialize its tagged envelopes, and edit a target.
    await page.getByLabel("Started from").selectOption({ label: "$1,200.00 from Example Consulting into Business Checking, Dec 20" });
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Example Consulting deposit");
    await expect(page.getByLabel("Date", { exact: true })).toHaveValue("2026-12-20");
    await expect(page.getByText("Offered first: the deposit went to a biz account")).toBeVisible();
    await expect(page.getByLabel("Amount for Supplies")).toHaveValue("41.67");
    await expect(page.getByLabel("Amount for Dining")).toHaveValue("0.00");
    await page.getByRole("button", { name: "Edit target for Supplies" }).click();
    await page.getByLabel("Target", { exact: true }).fill("300.00");
    await page.getByRole("button", { name: "Save target" }).click();
    await expect(page.getByLabel("Amount for Supplies")).toHaveValue("50.00");
    await expect(summary(page, "Left from deposit")).toContainText("$1,150.00");

    // Cross tags, hide one category, then test both warnings and the blocked save.
    await page.getByLabel("Amount for Dining").fill("500.00");
    await expect(page.getByText(/personal is \$78.26 short: transfer \$78.26 from Business Checking to Everyday Checking/)).toBeVisible();
    await page.getByLabel("Tag", { exact: true }).selectOption({ label: "biz" });
    await expect(summary(page, "Assigned")).toContainText("$550.00");
    await expect(summary(page, "Available after fill")).toContainText("$976.00");
    await expect(page.getByRole("button", { name: "Save fill" })).toBeEnabled();
    await page.getByLabel("Amount for Supplies").fill("1200.00");
    await expect(page.getByText(/Assigned is \$174.00 more/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Save fill" })).toBeDisabled();
    await page.getByLabel("Amount for Supplies").fill("50.00");
    await page.getByRole("button", { name: "Save fill" }).click();

    await expect(page).toHaveURL(/\/$/);
    await expect(supplies).toContainText("$212.00 of $300.00");
    await expect(page.getByText("$976.00", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Start a fill" }).click();
    await expect(page.getByLabel("Started from").locator("option")).toHaveCount(1);
    await page.getByRole("link", { name: "Settings", exact: true }).last().click();
    await expect(page).toHaveURL(/\/settings\/budget$/);
    await expect(page.getByLabel("Fills per month")).toHaveValue("2");
    await page.getByLabel("Fills per month").fill("3");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("status")).toHaveText("Saved.");
    await page.reload();
    await expect(page.getByLabel("Fills per month")).toHaveValue("3");
  } finally {
    await reseed();
  }
});
