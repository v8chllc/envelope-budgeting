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
