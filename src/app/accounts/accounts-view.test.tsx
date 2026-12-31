// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { AccountsViewData } from "@/server/ledger-operations-db";
import { TopBar } from "../top-bar";
import { AccountsView } from "./accounts-view";

vi.mock("../sign-out", () => ({ signOut: async () => {} }));

const account = {
  id: "bank", name: "Checking", kind: "checking" as const, tag: { name: "biz", primary: true },
  balanceCents: 310000, clearedBalanceCents: 322500, minimumBalanceCents: 400000,
};
function render(data: AccountsViewData) {
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(<AccountsView data={data} />);
  return container;
}

it("places Accounts after Budget in the main navigation and renders the balances, tags, minimums and total", () => {
  const navigation = document.createElement("div");
  navigation.innerHTML = renderToStaticMarkup(<TopBar accounts />);
  expect([...navigation.querySelectorAll("nav a")].map(link => link.textContent)).toEqual(["Budget", "Accounts", "Transactions", "Cards", "Settings"]);
  expect(navigation.querySelector('[aria-current="page"]')?.getAttribute("href")).toBe("/accounts");
  const container = render({ accounts: [account, {
    id: "cash", name: "Example cash", kind: "cash", tag: null, balanceCents: 1000, clearedBalanceCents: 2000, minimumBalanceCents: null,
  }], totalCents: BigInt(311000) });
  const rows = [...container.querySelectorAll('[role="row"]')];
  expect(rows[1].textContent).toContain("biz");
  expect(rows[1].textContent).toContain("$3,100.00");
  expect(rows[1].textContent).toContain("$3,225.00");
  expect(rows[1].textContent).toContain("$4,000.00");
  expect(rows[1].querySelector('a')?.getAttribute("href")).toBe("/transactions?account=bank");
  expect(rows[2].textContent).toContain("Untagged");
  expect(rows[2].textContent).toContain("$10.00");
  expect(rows.at(-1)?.textContent).toContain("Total$3,110.00");
  expect(container.querySelector('a[href="/settings/accounts"]')?.textContent).toBe("Manage accounts");
});

it("uses the full balance for a warning only below an assigned minimum", () => {
  const balances = [310000, 400000, 410000];
  const container = render({
    accounts: [
      ...balances.map((balanceCents, index) => ({ ...account, id: String(index), balanceCents, clearedBalanceCents: 500000 })),
      { ...account, id: "none", balanceCents: -100, minimumBalanceCents: null },
    ],
    totalCents: BigInt(1119900),
  });
  const rows = [...container.querySelectorAll('[role="row"]')];
  expect(rows[1].textContent).toContain("$900.00 below minimum");
  for (const row of rows.slice(2, 5)) expect(row.textContent).not.toContain("below minimum");
});

it("shows the empty state and links to account settings", () => {
  const container = render({ accounts: [], totalCents: BigInt(0) });
  expect(container.textContent).toContain("No accounts yet");
  expect(container.textContent).toContain("Add your bank accounts and cash in Settings to see their balances here.");
  expect(container.querySelector('a[href="/settings/accounts"]')?.textContent).toBe("Add accounts");
  expect(container.querySelector('[role="table"]')).toBeNull();
});
