import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import { localTestDatabaseUrl } from "../support/local-test-db";
import { syntheticServerEnv } from "../support/browser-env";

function envelope(page: Page, name: string) {
  return page.getByRole("row").filter({ has: page.getByRole("rowheader", { name, exact: true }) });
}

test("retains Budget folder disclosures through navigation and reload", async ({ page }) => {
  await page.goto("/");
  const food = page.getByRole("button", { name: "Food", exact: true });
  const home = page.getByRole("button", { name: "Home", exact: true });
  await expect(food).toHaveAttribute("aria-expanded", "true");
  await expect(home).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("button", { name: "Collapse all" }).click();
  await expect(food).toHaveAttribute("aria-expanded", "false");
  await expect(home).toHaveAttribute("aria-expanded", "false");
  await expect(envelope(page, "Food")).toContainText("1 behind");
  await expect(envelope(page, "Home")).not.toContainText("behind");
  await expect(envelope(page, "Dining")).toHaveCount(0);
  await expect(envelope(page, "Groceries")).toHaveCount(0);
  await expect(envelope(page, "Travel")).toBeVisible();

  await page.getByLabel("Tag", { exact: true }).selectOption({ label: "biz" });
  await expect(food).toHaveAttribute("aria-expanded", "false");
  await expect(envelope(page, "Food")).not.toContainText("behind");
  await page.getByLabel("Tag", { exact: true }).selectOption("");
  await expect(envelope(page, "Food")).toContainText("1 behind");

  await page.getByRole("link", { name: "Cards", exact: true }).click();
  await expect(page).toHaveURL(/\/cards$/);
  await page.getByRole("link", { name: "Budget", exact: true }).click();
  await expect(food).toHaveAttribute("aria-expanded", "false");
  await expect(home).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await expect(food).toHaveAttribute("aria-expanded", "false");
  await expect(home).toHaveAttribute("aria-expanded", "false");
  await expect(envelope(page, "Groceries")).toHaveCount(0);

  await food.click();
  await expect(food).toHaveAttribute("aria-expanded", "true");
  await expect(envelope(page, "Groceries")).toBeVisible();
  await expect(home).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Expand all" }).click();
  await expect(home).toHaveAttribute("aria-expanded", "true");
  await expect(envelope(page, "Supplies")).toBeVisible();
});

test("reads seeded Budget, filters full balances, and reaches negative and empty states", async ({ page }) => {
  const databaseUrl = localTestDatabaseUrl(process.env.TEST_DATABASE_URL);
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Budget", exact: true })).toBeVisible();
    await expect(page.getByText("$1,526.00", { exact: true })).toBeVisible();
    await expect(envelope(page, "Groceries")).toContainText("$243.48 of $200.00");
    await expect(envelope(page, "Groceries")).toContainText("On track");
    await expect(envelope(page, "Dining")).toContainText("Behind");
    await expect(envelope(page, "Supplies")).toContainText("No due date");
    await expect(envelope(page, "Travel")).toContainText("$100.00");
    await expect(envelope(page, "Travel")).not.toContainText(" of ");
    await page.getByLabel("Tag", { exact: true }).selectOption({ label: "biz" });
    await expect(envelope(page, "Groceries")).toContainText("$243.48");
    await expect(envelope(page, "Supplies")).toBeVisible();
    await expect(envelope(page, "Food")).toContainText("$243.48");
    await expect(envelope(page, "Dining")).toHaveCount(0);
    await expect(envelope(page, "Travel")).toHaveCount(0);
    await expect(page.getByText("Showing envelopes tagged biz.", { exact: false })).toBeVisible();
    await page.getByRole("link", { name: "Cards", exact: true }).click();
    await expect(page).toHaveURL(/\/cards$/);
    await page.getByRole("link", { name: "Budget", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Budget", exact: true })).toBeVisible();

    // Change the disposable seeded ledger through its existing transaction UI.
    await page.getByRole("link", { name: "Transactions", exact: true }).click();
    await page.getByRole("button", { name: "Edit Starting balance" }).click();
    const editor = page.getByRole("form", { name: "Edit transaction" });
    await editor.getByLabel("Amount", { exact: true }).fill("-1000.00");
    await editor.getByLabel("Line 1 amount", { exact: true }).fill("-1000.00");
    await editor.getByRole("button", { name: "Save" }).click();
    await expect(editor).toHaveCount(0);
    await page.getByRole("link", { name: "Budget", exact: true }).click();
    await expect(page.getByText("Envelopes hold more than your accounts.")).toBeVisible();
    await expect(page.getByText("Add money to these accounts or lower a personal envelope.")).toBeVisible();

    await page.getByRole("link", { name: "Transactions", exact: true }).click();
    await page.getByRole("button", { name: "Edit Starting balance" }).click();
    await editor.getByLabel("Amount", { exact: true }).fill("1500.00");
    await editor.getByLabel("Line 1 amount", { exact: true }).fill("1500.00");
    await editor.getByRole("button", { name: "Save" }).click();
    await expect(editor).toHaveCount(0);
    await page.getByRole("link", { name: "Budget", exact: true }).click();

    // Clear category references in disposable fixtures while preserving account
    // balances and authentication for the empty Budget state.
    await pool.query(`begin;
      update transaction_line set envelope_id = null;
      update run_row set envelope_id = null, category_source = null;
      delete from fill;
      delete from category_tag;
      delete from envelope_target;
      delete from payee_mapping;
      delete from transaction_note;
      delete from envelope;
      delete from folder;
      commit;`);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "No envelopes yet" })).toBeVisible();
    await expect(page.getByText(/give them targets through Claude/)).toBeVisible();
    await expect(page.getByText("$2,114.70", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Add categories" })).toHaveAttribute("href", "/settings/categories");
  } finally {
    await pool.end();
    // Reseed all original fixtures for the Cards and Transactions journeys.
    await promisify(execFile)(process.execPath, ["--conditions=react-server", "--import", "tsx", "scripts/seed-demo.mts"], {
      env: syntheticServerEnv(databaseUrl),
    });
  }
});
