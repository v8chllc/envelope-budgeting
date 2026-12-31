import { expect, test, type Page } from "@playwright/test";

function transaction(page: Page, payee: string) {
  return page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: payee, exact: true }) });
}

test.describe.serial("seeded Transactions journeys", () => {
  test("corrects a transaction and reaches batch and transfer states", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Transactions" }).click();
    await expect(page).toHaveURL(/\/transactions$/);
    await expect(page.getByRole("heading", { name: "Transactions", exact: true })).toBeVisible();
    await expect(page.getByText("7 transactions", { exact: true })).toBeVisible();

    const consulting = transaction(page, "Example Consulting");
    const disclosure = consulting.getByRole("button", { name: "and 4 more lines" });
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(consulting).not.toContainText("Dining");
    await disclosure.click();
    await expect(consulting.getByRole("button", { name: "Hide lines" })).toHaveAttribute("aria-expanded", "true");
    for (const line of ["Food › Groceries $400.00", "Food › Dining $500.00", "Home › Supplies $150.00", "Travel $100.00", "Available $50.00"]) {
      await expect(consulting).toContainText(line);
    }
    await expect(page.getByRole("form", { name: "Edit transaction" })).toHaveCount(0);
    await consulting.getByRole("button", { name: "Hide lines" }).click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(consulting).not.toContainText("Dining");

    await page.getByRole("combobox", { name: "Account", exact: true }).selectOption({ label: "Business Checking" });
    await expect(transaction(page, "Example Transfer")).toBeVisible();
    await expect(transaction(page, "Example Corner Market")).toHaveCount(0);
    await page.getByRole("combobox", { name: "Account", exact: true }).selectOption("");
    await page.getByLabel("From", { exact: true }).fill("2026-12-18");
    await page.getByLabel("To", { exact: true }).fill("2026-12-18");
    await expect(page.getByText("2 transactions", { exact: true })).toBeVisible();
    await expect(transaction(page, "Example Corner Market")).toBeVisible();
    await expect(transaction(page, "Example Consulting")).toHaveCount(0);
    await page.getByLabel("From", { exact: true }).fill("");
    await page.getByLabel("To", { exact: true }).fill("");

    const market = transaction(page, "Example Corner Market");
    await market.getByRole("button", { name: "Batch 1" }).click();
    await expect(page.getByRole("heading", { name: "Batch 1 · MCP import" })).toBeVisible();
    await expect(page.getByText("3 transactions", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Undo batch" }).click();
    const confirmation = page.getByRole("dialog", { name: "Undo Batch 1?" });
    await expect(confirmation).toBeVisible();
    await expect(confirmation).toContainText("3 transactions");
    await confirmation.getByRole("button", { name: "Cancel" }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(market).toContainText("−$62.40");

    await market.getByRole("button", { name: "Edit Example Corner Market" }).click();
    const editor = page.getByRole("form", { name: "Edit transaction" });
    await expect(editor).toBeVisible();
    await expect(editor.getByLabel("Amount", { exact: true })).toHaveValue("-62.40");
    await editor.getByLabel("Amount", { exact: true }).fill("-65.40");
    await editor.getByRole("button", { name: "Save" }).click();
    await expect(editor.getByRole("alert")).toContainText("The lines add up to $62.40, not the amount $65.40.");
    await expect(market).toContainText("−$62.40");
    await expect(editor.getByLabel("Amount", { exact: true })).toHaveValue("-65.40");

    await editor.getByLabel("Line 1 amount", { exact: true }).fill("-51.40");
    await editor.getByRole("button", { name: "Save" }).click();
    await expect(editor).toHaveCount(0);
    await expect(market).toContainText("−$65.40");
    await expect(market).toContainText("$51.40");

    await page.getByRole("button", { name: "Undo batch" }).click();
    await confirmation.getByRole("button", { name: "Undo batch" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("This batch can’t be undone because a transaction in it was edited: Example Corner Market, Dec 18. Nothing changed.");
    await expect(market).toContainText("−$65.40");
    await expect(market.getByText(/^Edited /)).toBeVisible();
    await expect(transaction(page, "Example Consulting")).toBeVisible();
    await expect(transaction(page, "Example Hosting")).toBeVisible();
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect(page.getByText("7 transactions", { exact: true })).toBeVisible();

    const transfer = transaction(page, "Example Transfer");
    await transfer.getByRole("button", { name: "Edit Example Transfer" }).click();
    await expect(editor.getByRole("combobox", { name: "Kind", exact: true })).toHaveValue("transfer");
    await expect(editor.getByRole("combobox", { name: "To account", exact: true }).locator("option:checked")).toHaveText("Business Checking");
    await expect(editor.getByRole("region", { name: "Split lines" })).toHaveCount(0);
    await editor.getByLabel("Amount", { exact: true }).fill("-305.00");
    await editor.getByRole("button", { name: "Save" }).click();
    await expect(editor).toHaveCount(0);
    await expect(transfer).toContainText("−$305.00");

    await page.reload();
    await expect(market).toContainText("−$65.40");
    await expect(transfer).toContainText("−$305.00");
  });

  test("deletes transactions and reaches the empty ledger", async ({ page }) => {
    await page.goto("/transactions");
    for (const payee of [
      "Example Consulting", "Example Corner Market", "Example Hosting", "Example Transfer",
      "Example Card Payment", "Example Farmers Market", "Starting balance",
    ]) {
      const row = transaction(page, payee);
      await row.getByRole("button", { name: `Edit ${payee}` }).click();
      const editor = page.getByRole("form", { name: "Edit transaction" });
      await editor.getByRole("button", { name: "Delete", exact: true }).click();
      await expect(row).toBeVisible();
      await editor.getByRole("button", { name: "Confirm delete" }).click();
      await expect(row).toHaveCount(0);
    }
    await expect(page.getByRole("heading", { name: "No transactions yet" })).toBeVisible();
    await page.getByRole("link", { name: "Go to Cards" }).click();
    await expect(page.getByRole("heading", { name: "Cards", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Settings" }).click();
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  });
});
