import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { localTestDatabaseUrl } from "../support/local-test-db";

test("shows the account balances and a low minimum at desktop and phone widths", async ({ page }) => {
  const pool = new Pool({ connectionString: localTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
  try {
    await pool.query("update budget_account set minimum_balance_cents = 400000 where name = 'Business Checking'");
    await page.setViewportSize({ width: 1280, height: 832 });
    await page.goto("/accounts");
    const table = page.getByRole("table", { name: "Account balances" });
    const business = table.getByRole("row").filter({ has: page.getByRole("link", { name: "Business Checking" }) });
    await expect(table.getByRole("columnheader", { name: "Balance" })).toBeVisible();
    await expect(business).toContainText("below minimum");
    await expect(business).toContainText("$4,000.00");
    await expect(table.getByRole("row").filter({ hasText: "Total" })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 845 });
    await expect(business).toContainText("Cleared");
    await expect(business).toContainText("Minimum $4,000.00");
    await expect(business.getByText(/below minimum/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  } finally {
    await pool.query("update budget_account set minimum_balance_cents = null where name = 'Business Checking'");
    await pool.end();
  }
});
