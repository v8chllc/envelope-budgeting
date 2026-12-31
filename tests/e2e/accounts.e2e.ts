import { expect, test, type Page } from "@playwright/test";

async function addSyntheticAccount(page: Page, name: string, minimum = "") {
  await page.getByRole("button", { name: "Add account" }).click();
  const form = page.getByRole("form", { name: "Add account" });
  await form.getByLabel("Name", { exact: true }).fill(name);
  await form.getByLabel("Type").selectOption("savings");
  await form.getByLabel("Minimum balance (optional)").fill(minimum);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: `Edit ${name}` })).toBeVisible();
}

async function deleteSyntheticAccount(page: Page, name: string) {
  await page.getByRole("button", { name: `Edit ${name}` }).click();
  await page.getByRole("form", { name: "Edit account" }).getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("dialog", { name: `Delete ${name}?` }).getByRole("button", { name: "Delete account" }).click();
  await expect(page.getByRole("button", { name: `Edit ${name}` })).toHaveCount(0);
}

test("shows the account balances and a low minimum at desktop and phone widths", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 832 });
  await page.goto("/settings/accounts");
  await addSyntheticAccount(page, "Example Reserve", "4000.00");
  await addSyntheticAccount(page, "Example Savings");
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Accounts" }).click();
  const table = page.getByRole("table", { name: "Account balances" });
  const reserve = table.getByRole("row").filter({ has: page.getByRole("link", { name: "Example Reserve" }) });
  await expect(table.getByRole("columnheader", { name: "Balance" })).toBeVisible();
  await expect(reserve).toContainText("$4,000.00 below minimum");
  await expect(table.getByRole("link", { name: "Example Savings" })).toBeVisible();
  await expect(table.getByRole("row").filter({ hasText: "Total" })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 845 });
  await expect(reserve).toContainText("Cleared");
  await expect(reserve).toContainText("Minimum $4,000.00");
  await expect(reserve.getByText(/below minimum/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  // An account without transactions still opens the existing filter selected.
  await reserve.getByRole("link", { name: "Example Reserve" }).click();
  await expect(page.getByRole("combobox", { name: "Account", exact: true }).locator("option:checked")).toHaveText("Example Reserve");
  await expect(page.getByText("No transactions match these filters.")).toBeVisible();
  await page.getByRole("combobox", { name: "Account", exact: true }).selectOption("");
  await expect(page.getByText("7 transactions", { exact: true })).toBeVisible();

  await page.goto("/settings/accounts");
  await deleteSyntheticAccount(page, "Example Reserve");
  await deleteSyntheticAccount(page, "Example Savings");
});

test("opens Transactions from Accounts with an editable filter and includes both transfer sides", async ({ page }) => {
  await page.goto("/accounts");
  await page.getByRole("link", { name: "Business Checking" }).click();
  const filter = page.getByRole("combobox", { name: "Account", exact: true });
  const transfer = page.getByRole("rowheader", { name: "Example Transfer" });
  await expect(filter.locator("option:checked")).toHaveText("Business Checking");
  await expect(transfer).toBeVisible();
  await expect(page.getByRole("rowheader", { name: "Example Corner Market" })).toHaveCount(0);

  await filter.selectOption({ label: "Everyday Checking" });
  await expect(transfer).toBeVisible();
  await expect(page.getByRole("rowheader", { name: "Example Corner Market" })).toBeVisible();
  await filter.selectOption("");
  await expect(page.getByText("7 transactions", { exact: true })).toBeVisible();

  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Accounts" }).click();
  await page.getByRole("link", { name: "Cash", exact: true }).click();
  await expect(filter.locator("option:checked")).toHaveText("Cash");
  await expect(transfer).toHaveCount(0);
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Transactions" }).click();
  await expect(filter).toHaveValue("");
  await expect(page.getByText("7 transactions", { exact: true })).toBeVisible();
});

test("manages accounts in Settings and keeps the form after a refused save or delete", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 832 });
  await page.goto("/settings/accounts");
  const frame = await page.locator("main").evaluate((main) => {
    const { left, right, width } = main.getBoundingClientRect();
    return { width, marginDifference: Math.abs(left - (innerWidth - right)) };
  });
  expect(frame.width).toBeLessThanOrEqual(1152);
  expect(frame.marginDifference).toBeLessThanOrEqual(1);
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
