import { expect, test, type Page } from "@playwright/test";

function card(page: Page, name: string) {
  return page.getByRole("row").filter({ has: page.getByRole("rowheader", { name, exact: true }) });
}

test.describe.serial("seeded Cards journeys", () => {
  test("shows all seeded states and their actions", async ({ page }) => {
    await page.goto("/cards");
    const upload = card(page, "Demo Upload");
    await expect(upload.getByRole("cell", { name: "Upload", exact: true })).toBeVisible();
    await expect(upload.getByRole("link", { name: "Upload export" })).toBeVisible();
    await expect(upload.getByRole("button", { name: "Reset" })).toHaveCount(0);

    for (const [name, step] of [["Demo Reconcile", "Reconcile"], ["Demo Categorize", "Categorize"]]) {
      const row = card(page, name);
      await expect(row.getByRole("cell", { name: step, exact: true })).toBeVisible();
      await expect(row.getByRole("link", { name: "Continue" })).toHaveAttribute("href", new RegExp(`/${step.toLowerCase()}$`));
      await expect(row.getByRole("button", { name: "Reset" })).toBeVisible();
    }

    const split = card(page, "Demo Split");
    await expect(split.getByRole("cell", { name: "Split ready", exact: true })).toBeVisible();
    await expect(split.getByRole("link", { name: "View split" })).toBeVisible();
    await expect(split.getByRole("link", { name: "Upload export" })).toBeVisible();
    await expect(split.getByRole("button", { name: "Reset" })).toBeVisible();

    const done = card(page, "Demo Done");
    await expect(done.getByRole("cell", { name: "Done", exact: true })).toBeVisible();
    await expect(done.getByRole("link", { name: "View split" })).toBeVisible();
    await expect(done.getByRole("link", { name: "Upload export" })).toBeVisible();
    await expect(done.getByRole("button", { name: "Reset" })).toBeVisible();
  });

  test("takes an upload through Reconcile, Categorize and Split", async ({ page }) => {
    await page.goto("/cards");
    await card(page, "Demo Upload").getByRole("link", { name: "Upload export" }).click();
    await page.getByLabel("Current card balance").fill("12.50");
    await page.locator('input[type="file"]').setInputFiles({
      name: "example.csv", mimeType: "text/csv",
      buffer: Buffer.from("Date,Description,Amount\n11/01/2026,Example journey shop,12.50"),
    });
    await page.getByRole("button", { name: "Load 1 rows" }).click();
    await expect(page).toHaveURL(/\/reconcile$/);
    await page.getByRole("row").filter({ hasText: "Example journey shop" }).getByRole("checkbox").check();
    await expect(page.getByRole("region", { name: "Difference" })).toContainText("$0.00");
    await page.getByRole("link", { name: "Continue to categorize" }).click();
    await page.getByRole("button", { name: /Category for Example journey shop/ }).click();
    await page.getByRole("button", { name: "Food › Groceries", exact: true }).click();
    await page.getByRole("link", { name: "Continue to split" }).click();
    await expect(page).toHaveURL(/\/split$/);
    await expect(page.getByRole("row").filter({ hasText: "Food › Groceries" })).toContainText("$12.50");
    await page.getByRole("button", { name: "Mark entered in Goodbudget" }).click();
    await expect(card(page, "Demo Upload").getByRole("cell", { name: "Done", exact: true })).toBeVisible();
  });

  test("records a seeded Split payment and sees it in Transactions", async ({ page }) => {
    await page.goto("/cards");
    await card(page, "Demo Split").getByRole("link", { name: "View split" }).click();
    await expect(page.getByRole("heading", { name: "Demo Split: split" })).toBeVisible();
    const splitUrl = page.url();
    await page.getByRole("button", { name: "Record payment", exact: true }).click();
    const form = page.getByRole("region", { name: "Record payment", exact: true });
    await expect(form).toBeVisible();
    await expect(form.getByRole("combobox", { name: /^Paying account/ }).locator("option:checked")).toHaveText("Everyday Checking");
    await expect(form.getByRole("combobox", { name: /^Tag/ }).locator("option:checked")).toHaveText("personal");
    const today = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "America/Chicago" }).format(new Date());
    await expect(form.getByLabel("Date", { exact: true })).toHaveValue(today);
    await form.getByRole("button", { name: "Record $40.00" }).click();
    const recorded = page.getByRole("region", { name: "Payment recorded", exact: true });
    await expect(recorded).toContainText("$40.00 from Everyday Checking");
    await expect(recorded).toContainText("2 split lines, tagged personal");
    await expect(page.getByRole("button", { name: "Mark entered in Goodbudget" })).toBeVisible();
    await page.reload();
    await expect(recorded).toBeVisible();
    await recorded.getByRole("link", { name: "View in Transactions" }).click();
    await expect(page).toHaveURL(/\/transactions$/);
    const payment = page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "Demo Split payment", exact: true }) });
    await expect(payment).toContainText("−$40.00");
    await expect(payment).toContainText("Everyday Checking");
    await expect(payment).toContainText("Food › Groceries");
    await expect(payment).toContainText("Food › Dining");
    await expect(payment).toContainText("Card payment");
    await expect(payment.getByLabel("Not cleared")).toBeVisible();

    // Restore the seeded ledger for the independent Transactions journeys.
    await payment.getByRole("button", { name: "Edit Demo Split payment" }).click();
    const editor = page.getByRole("form", { name: "Edit transaction" });
    await editor.getByRole("button", { name: "Delete", exact: true }).click();
    await editor.getByRole("button", { name: "Confirm delete" }).click();
    await expect(payment).toHaveCount(0);
    await page.goto(splitUrl);
    await expect(page.getByRole("button", { name: "Record payment", exact: true })).toBeEnabled();
  });

  test("cancels and confirms Reset on a seeded card", async ({ page }) => {
    await page.goto("/cards");
    const row = card(page, "Demo Reconcile");
    await row.getByRole("button", { name: "Reset" }).click();
    await expect(page.getByRole("dialog")).toContainText("Demo Reconcile");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(row.getByRole("cell", { name: "Reconcile", exact: true })).toBeVisible();
    await row.getByRole("button", { name: "Reset" }).click();
    await page.getByRole("button", { name: "Confirm reset" }).click();
    await expect(row.getByRole("cell", { name: "Upload", exact: true })).toBeVisible();
    await expect(row.getByRole("link", { name: "Upload export" })).toBeVisible();
    await expect(card(page, "Demo Done").getByRole("cell", { name: "Done", exact: true })).toBeVisible();
  });
});
