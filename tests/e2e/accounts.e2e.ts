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

test("manages accounts in Settings and keeps the form after a refused save or delete", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 832 });
  await page.goto("/settings/accounts");
  const table = page.getByRole("table", { name: "Saved accounts" });
  await page.getByRole("button", { name: "Add account" }).click();
  const add = page.getByRole("form", { name: "Add account" });
  await add.getByLabel("Name", { exact: true }).fill("Vacation Savings");
  await add.getByLabel("Type").selectOption("savings");
  await add.getByLabel("Tag").selectOption({ label: "personal" });
  await add.getByLabel("Minimum balance (optional)").fill("4,000.00");
  await add.getByRole("button", { name: "Save" }).click();
  const newRow = table.getByRole("row").filter({ has: page.getByRole("button", { name: "Edit Vacation Savings" }) });
  await expect(newRow).toBeVisible();
  await expect(newRow).toContainText("$4,000.00");

  await page.setViewportSize({ width: 390, height: 1237 });
  await newRow.getByRole("button", { name: "Edit Vacation Savings" }).click();
  const edit = page.getByRole("form", { name: "Edit account" });
  await expect(edit.getByLabel("Minimum balance (optional)")).toHaveValue("4,000.00");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await edit.getByLabel("Name", { exact: true }).fill("Business Checking");
  await edit.getByLabel("Minimum balance (optional)").fill("500.00");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit.getByRole("alert")).toContainText("already exists");
  await expect(edit.getByLabel("Name", { exact: true })).toHaveValue("Business Checking");
  await expect(edit.getByLabel("Minimum balance (optional)")).toHaveValue("500.00");
  await edit.getByLabel("Name", { exact: true }).fill("Vacation Savings");
  await edit.getByLabel("Minimum balance (optional)").fill("");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toHaveCount(0);
  await expect(newRow).not.toContainText("$4,000.00");

  await page.setViewportSize({ width: 1280, height: 832 });
  await table.getByRole("button", { name: "Edit Business Checking" }).click();
  await edit.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("dialog", { name: "Delete Business Checking?" }).getByRole("button", { name: "Delete account" }).click();
  await expect(edit.getByRole("alert")).toContainText("used by a transaction");
  await expect(table.getByRole("button", { name: "Edit Business Checking" })).toBeVisible();
  await edit.getByRole("button", { name: "Cancel", exact: true }).click();

  await newRow.getByRole("button", { name: "Edit Vacation Savings" }).click();
  await edit.getByRole("button", { name: "Delete", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "Delete Vacation Savings?" });
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(newRow).toBeVisible();
  await edit.getByRole("button", { name: "Delete", exact: true }).click();
  await confirmation.getByRole("button", { name: "Delete account" }).click();
  await expect(newRow).toHaveCount(0);
});
