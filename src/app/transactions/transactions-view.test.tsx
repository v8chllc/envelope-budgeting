// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const operations = vi.hoisted(() => ({ editTransaction: vi.fn(), deleteTransaction: vi.fn(), undoBatch: vi.fn(), refresh: vi.fn() }));
vi.mock("@/server/ledger-operations", () => operations);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: operations.refresh }) }));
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
Object.assign(HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) { this.open = true; },
  close(this: HTMLDialogElement) { this.open = false; },
});
beforeEach(() => {
  vi.clearAllMocks();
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
  expect(rows()[1].textContent).toContain("Dec 18Example CheckingExample Market−$12.50Food › GroceriesExample tag✓MCP importBatch 1Edit");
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

const button = (label: string, area: ParentNode = container) => [...area.querySelectorAll("button")].find((item) => item.textContent === label)!;
async function click(item: HTMLElement) { await act(async () => item.click()); }

it("edits signed expense amounts, preserves drafts and shows operation refusal without changing the list", async () => {
  operations.editTransaction.mockResolvedValueOnce({ error: "Transaction lines must sum to the amount." }).mockResolvedValueOnce({ ok: true });
  await act(async () => root.render(<TransactionsView {...props} />));
  await click(container.querySelector('button[aria-label="Edit Example Market"]')!);
  const form = container.querySelector('form[aria-label="Edit transaction"]')!;
  const amount = [...form.querySelectorAll("input")].find((input) => input.parentElement?.textContent === "Amount")!;
  await change(amount, "-15.00");
  await click(button("Save"));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Transaction lines must sum to the amount. Nothing was saved.");
  expect(container.querySelector("tbody")?.textContent).toContain("−$12.50");
  expect(amount.value).toBe("-15.00");
  await change(form.querySelector('input[aria-label="Line 1 amount"]')!, "-15.00");
  await click(button("Save"));
  expect(operations.editTransaction).toHaveBeenLastCalledWith("expense", expect.objectContaining({
    amountCents: -1500, lines: [{ envelopeId: "groceries", amountCents: -1500 }],
  }));
  expect(operations.refresh).toHaveBeenCalledTimes(1);
  expect(container.querySelector('form[aria-label="Edit transaction"]')).toBeNull();
});

it("edits a transfer without category lines, shows a missing-account refusal, then confirms deletion", async () => {
  operations.editTransaction.mockResolvedValueOnce(null).mockResolvedValueOnce({ ok: true });
  operations.deleteTransaction.mockResolvedValueOnce({ ok: true });
  await act(async () => root.render(<TransactionsView {...props} />));
  await click(container.querySelector('button[aria-label="Edit Example Move"]')!);
  const form = container.querySelector('form[aria-label="Edit transaction"]')!;
  expect(form.querySelector('[aria-label="Split lines"]')).toBeNull();
  const other = [...form.querySelectorAll("select")].find((select) => select.parentElement?.textContent?.startsWith("Other account"))!;
  await change(other, "");
  await click(button("Save"));
  expect(operations.editTransaction).toHaveBeenLastCalledWith("transfer", expect.objectContaining({ otherAccountId: null, lines: [] }));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Nothing was saved.");
  await change(other, "savings");
  await click(button("Save"));
  expect(operations.editTransaction).toHaveBeenLastCalledWith("transfer", expect.objectContaining({ otherAccountId: "savings", lines: [] }));
  await click(container.querySelector('button[aria-label="Edit Example Move"]')!);
  await click(button("Delete"));
  expect(operations.deleteTransaction).not.toHaveBeenCalled();
  await click(button("Confirm delete"));
  expect(operations.deleteTransaction).toHaveBeenCalledWith("transfer");
});

it("limits the batch view, confirms undo before calling the operation and shows refusal or refreshes", async () => {
  operations.undoBatch.mockResolvedValueOnce({ error: "This batch cannot be undone because its transactions have changed." }).mockResolvedValueOnce({ ok: true });
  await act(async () => root.render(<TransactionsView {...props} />));
  await click(button("Batch 1"));
  expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  await click(button("Undo batch"));
  expect(operations.undoBatch).not.toHaveBeenCalled();
  await click(button("Cancel", container.querySelector("dialog")!));
  expect(operations.undoBatch).not.toHaveBeenCalled();
  await click(button("Undo batch"));
  await click(button("Undo batch", container.querySelector("dialog")!));
  expect(operations.undoBatch).toHaveBeenCalledWith("batch");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("This batch cannot be undone because its transactions have changed. Nothing changed.");
  expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  await click(button("Undo batch"));
  await click(button("Undo batch", container.querySelector("dialog")!));
  expect(operations.refresh).toHaveBeenCalledTimes(1);
});
