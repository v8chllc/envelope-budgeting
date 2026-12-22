// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { TransactionsView, type Transaction, type TransactionsProps } from "./transactions-view";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const transaction: Transaction = {
  id: "expense", userId: "synthetic-user", accountId: "checking", otherAccountId: null,
  kind: "expense", date: "2026-12-18", payee: "Example Market", amountCents: -1250,
  cleared: true, notes: "", tagId: "tag", source: "mcp", sourceId: null, batchId: "batch",
  lines: [{ transactionId: "expense", position: 0, envelopeId: "groceries", amountCents: -1250 }],
};
const props: TransactionsProps = {
  accounts: [{ id: "checking", name: "Example Checking" }, { id: "savings", name: "Example Savings" }],
  tags: [{ id: "tag", name: "Example tag" }],
  categories: [{ id: "groceries", path: "Food › Groceries" }],
  batches: [{ id: "batch", userId: "synthetic-user", createdAt: new Date("2026-12-18"), undoneAt: null, undoBlocked: false }],
  transactions: [transaction, { ...transaction, id: "transfer", date: "2026-12-20", kind: "transfer",
    otherAccountId: "savings", payee: "Example Move", cleared: false, source: "manual", batchId: null, lines: [] }],
};
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
async function change(field: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
it("shows every transaction field in descending date order and filters inclusively by account and date", async () => {
  await act(async () => root.render(<TransactionsView {...props} />));
  const rows = () => [...container.querySelectorAll("tbody tr")];
  expect(rows()[0].textContent).toContain("Example Move");
  expect(rows()[1].textContent).toContain("Dec 18Example CheckingExample Market−$12.50Food › GroceriesExample tag✓MCP importBatch 1");
  expect(rows()[0].textContent).toContain("Transfer to Example Savings");
  expect(rows()[0].querySelector('[aria-label="Not cleared"]')).toBeTruthy();
  await change(container.querySelector("select")!, "savings");
  expect(rows()).toHaveLength(1);
  expect(rows()[0].textContent).toContain("Example Move");
  await change(container.querySelector("select")!, "");
  const [from, to] = container.querySelectorAll("input");
  await change(from, "2026-12-18");
  await change(to, "2026-12-18");
  expect(rows()).toHaveLength(1);
  expect(rows()[0].textContent).toContain("Example Market");
  await change(from, "2026-12-19");
  expect(container.textContent).toContain("No transactions match these filters.");
});
it("shows the empty state and Cards link for an empty ledger", async () => {
  await act(async () => root.render(<TransactionsView {...props} transactions={[]} />));
  expect(container.textContent).toContain("No transactions yet");
  expect(container.querySelector('a[href="/"]')?.textContent).toBe("Go to Cards");
});
