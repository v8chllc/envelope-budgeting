// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BudgetView } from "@/server/budget-view-db";
import { BudgetScreen } from "./budget-screen";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const target = { envelopeId: "food", effectiveDate: "2026-12-01", amountCents: 60000, cadence: "monthly" as const, dueDate: "2026-12-31", startDate: null, progress: { dueDate: "2026-12-31", cycleStart: "2026-11-30", expectedCents: 40645 } };
const budget: BudgetView = {
  today: "2026-12-21", accountCount: 2,
  folders: [{ id: "home", name: "Home", parentFolderId: null }, { id: "food-folder", name: "Food", parentFolderId: "home" }, { id: "other", name: "Other", parentFolderId: null }],
  envelopes: [
    { id: "food", name: "Groceries", folderId: "food-folder", tagIds: ["biz", "personal"], balanceCents: 42000, target },
    { id: "utilities", name: "Utilities", folderId: "home", tagIds: ["personal"], balanceCents: 3000, target: { ...target, envelopeId: "utilities", dueDate: null, progress: { dueDate: null, cycleStart: null, expectedCents: null } } },
    { id: "gifts", name: "Gifts", folderId: "other", tagIds: [], balanceCents: 1000, target: null },
    { id: "hosting", name: "Hosting", folderId: null, tagIds: ["biz"], balanceCents: 4500, target: { ...target, envelopeId: "hosting" } },
  ],
  available: { accountsCents: BigInt(100000), envelopesCents: BigInt(50500), availableCents: BigInt(49500), untaggedCategories: ["Gifts"] },
  tags: [
    { tagId: "biz", name: "biz", accountsCents: BigInt(50000), envelopesCents: BigInt(25500), availableCents: BigInt(24500), accountNames: ["Example business"], sharedCategories: ["Groceries"] },
    { tagId: "personal", name: "personal", accountsCents: BigInt(50000), envelopesCents: BigInt(24000), availableCents: BigInt(26000), accountNames: ["Example personal"], sharedCategories: ["Groceries"] },
  ],
};
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});
async function render(value = budget) {
  await act(async () => root.render(<BudgetScreen budget={value} />));
}
function row(name: string) {
  return Array.from(container.querySelectorAll("tbody tr")).find((item) => item.querySelector("th")?.textContent?.trim().replace(/^[▾▸]\s*/, "") === name);
}

it("shows available totals and target, no due date, and no target states", async () => {
  await render();
  expect(container.textContent).toContain("$495.00");
  expect(container.textContent).toContain("$1,000.00 in 2 accounts − $505.00 in envelopes");
  expect(container.textContent).toContain("Untagged Gifts ($10.00) counts only here.");
  expect(container.textContent).toContain("Groceries counts half.");
  expect(row("Groceries")?.textContent).toContain("$420.00 of $600.00");
  expect(row("Groceries")?.textContent).toContain("On track");
  expect(row("Hosting")?.textContent).toContain("Behind $361.45");
  expect(row("Utilities")?.textContent).toContain("No due date");
  expect(row("Utilities")?.textContent).not.toContain("Expected");
  expect(row("Gifts")?.textContent).toContain("$10.00");
  expect(row("Gifts")?.textContent).not.toContain(" of ");
  expect(row("Gifts")?.querySelector("[aria-hidden]")).toBeNull();
  expect(row("Home")?.textContent).toContain("$450.00");
});

it("filters by tag at full shared balances and recalculates visible ancestor totals", async () => {
  await render();
  const select = container.querySelector("select")!;
  await act(async () => {
    select.value = "biz";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(row("Groceries")?.textContent).toContain("$420.00");
  expect(row("Food")?.textContent).toContain("$420.00");
  expect(row("Home")?.textContent).toContain("$420.00");
  expect(row("Utilities")).toBeUndefined();
  expect(row("Gifts")).toBeUndefined();
  expect(row("Other")).toBeUndefined();
  expect(container.textContent).toContain("Showing envelopes tagged biz");
  expect(container.textContent).toContain("$245.00");
});

it("renders a negative Available explanation and the empty budget route", async () => {
  await render({
    ...budget, available: { ...budget.available, availableCents: BigInt(-1500) },
    tags: [{ ...budget.tags[0], availableCents: BigInt(-300) }],
  });
  expect(container.textContent).toContain("−$15.00");
  expect(container.textContent).toContain("Envelopes hold more than your accounts.");
  expect(container.textContent).toContain("−$3.00");
  expect(container.textContent).toContain("Add money to these accounts or lower a biz envelope.");
  await render({ ...budget, envelopes: [] });
  expect(container.textContent).toContain("No envelopes yet");
  expect(container.textContent).toContain("through Claude");
  expect(container.querySelector('a[href="/settings/categories"]')?.textContent).toBe("Add categories");
  expect(container.querySelector("table")).toBeNull();
});

function folderButton(name: string) {
  return row(name)!.querySelector("button")!;
}

async function click(button: HTMLButtonElement) {
  await act(async () => button.click());
}

async function clickAll(name: string) {
  await click(Array.from(container.querySelectorAll("button")).find((button) => button.textContent === name)!);
}

function rowNames() {
  return Array.from(container.querySelectorAll("tbody th")).map((header) => header.textContent?.replace(/^[▾▸]\s*/, ""));
}

const behindBudget: BudgetView = {
  ...budget,
  envelopes: [
    { ...budget.envelopes[0], balanceCents: 20000, tagIds: ["biz"] },
    { ...budget.envelopes[1], target: { ...target, envelopeId: "utilities" } },
    ...budget.envelopes.slice(2),
    { id: "untargeted", name: "Other bill", folderId: "home", balanceCents: 0, tagIds: [], target: null },
    { id: "undated", name: "Undated", folderId: "other", balanceCents: 0, tagIds: [], target: budget.envelopes[1].target },
  ],
};

it("discloses descendants while retaining nested state, ordering, totals and available balances", async () => {
  await render();
  const order = rowNames();
  const original = container.textContent;
  await click(folderButton("Food"));
  expect(folderButton("Food").getAttribute("aria-expanded")).toBe("false");
  expect(row("Groceries")).toBeUndefined();
  await click(folderButton("Home"));
  expect(folderButton("Home").getAttribute("aria-expanded")).toBe("false");
  expect(rowNames()).toEqual(["Home", "Other", "Gifts", "Hosting"]);
  expect(row("Home")?.textContent).toContain("$450.00");
  expect(container.textContent).toContain("$495.00");
  await click(folderButton("Home"));
  expect(folderButton("Home").getAttribute("aria-expanded")).toBe("true");
  expect(folderButton("Food").getAttribute("aria-expanded")).toBe("false");
  await click(folderButton("Food"));
  expect(rowNames()).toEqual(order);
  expect(container.textContent).toEqual(original);
});

it("collapses and expands all folders, keeping top-level envelopes visible", async () => {
  await render();
  const order = rowNames();
  await clickAll("Collapse all");
  expect(rowNames()).toEqual(["Home", "Other", "Hosting"]);
  await click(folderButton("Home"));
  expect(folderButton("Food").getAttribute("aria-expanded")).toBe("false");
  await clickAll("Expand all");
  expect(rowNames()).toEqual(order);
  expect(folderButton("Food").getAttribute("aria-expanded")).toBe("true");
  await render({ ...budget, folders: [], envelopes: budget.envelopes.filter((item) => item.folderId === null) });
  expect(container.querySelector("button")).toBeNull();
});

it("counts behind envelopes at every depth and keeps the count filtered while closed", async () => {
  await render(behindBudget);
  await clickAll("Collapse all");
  expect(row("Home")?.textContent).toContain("2 behind");
  expect(row("Other")?.textContent).not.toContain("behind");
  expect(row("Home")?.textContent).toContain("$230.00");
  const select = container.querySelector("select")!;
  await act(async () => {
    select.value = "biz";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(folderButton("Home").getAttribute("aria-expanded")).toBe("false");
  expect(row("Home")?.textContent).toContain("1 behind");
  expect(row("Home")?.textContent).toContain("$200.00");
  await click(folderButton("Home"));
  expect(row("Home")?.textContent).not.toContain("behind");
  expect(row("Food")?.textContent).toContain("1 behind");
  expect(folderButton("Food").getAttribute("aria-expanded")).toBe("false");
});

it("remembers closed folders on remount and leaves new folders open", async () => {
  await render();
  await click(folderButton("Home"));
  await act(async () => root.unmount());
  root = createRoot(container);
  await render({ ...budget, folders: [...budget.folders, { id: "new", name: "New", parentFolderId: null }] });
  expect(folderButton("Home").getAttribute("aria-expanded")).toBe("false");
  expect(folderButton("New").getAttribute("aria-expanded")).toBe("true");
  expect(row("Food")).toBeUndefined();
});

it("falls back to open folders with malformed or blocked storage and keeps controls usable", async () => {
  localStorage.setItem("budget.closedFolders", '{"invalid":true}');
  await render();
  expect(folderButton("Home").getAttribute("aria-expanded")).toBe("true");
  await act(async () => root.unmount());
  root = createRoot(container);
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("Storage blocked"); });
  await render();
  expect(folderButton("Home").getAttribute("aria-expanded")).toBe("true");
  await click(folderButton("Home"));
  expect(row("Food")).toBeUndefined();
  await click(folderButton("Home"));
  expect(row("Food")).toBeDefined();
});

it("applies bulk disclosure to folders hidden by the tag filter", async () => {
  await render();
  const select = container.querySelector("select")!;
  await act(async () => {
    select.value = "biz";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(row("Other")).toBeUndefined();
  await clickAll("Collapse all");
  await act(async () => {
    select.value = "";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(folderButton("Other").getAttribute("aria-expanded")).toBe("false");
  expect(row("Gifts")).toBeUndefined();
  await clickAll("Expand all");
  expect(folderButton("Other").getAttribute("aria-expanded")).toBe("true");
  expect(row("Gifts")).toBeDefined();
});

it("keeps disclosure controls working when storage writes fail", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Storage blocked"); });
  await render();
  await clickAll("Collapse all");
  expect(rowNames()).toEqual(["Home", "Other", "Hosting"]);
  await clickAll("Expand all");
  expect(row("Groceries")).toBeDefined();
});
