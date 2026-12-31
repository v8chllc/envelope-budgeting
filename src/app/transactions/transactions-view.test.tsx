// @vitest-environment jsdom
import { act, startTransition, Suspense, use, useState } from "react";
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
  accounts: [{ id: "checking", name: "Example Checking", tagId: "tag" }, { id: "savings", name: "Example Savings", tagId: null }],
  tags: [{ id: "tag", name: "Example tag" }],
  recorded: {},
  batchEdits: {},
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
  vi.resetAllMocks();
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
  expect(container.querySelector('a[href="/cards"]')?.textContent).toBe("Go to Cards");
});

it("starts with a selected account, includes both sides of transfers, and can clear or change selection", async () => {
  await act(async () => root.render(<TransactionsView {...props} initialAccount="savings" />));
  const select = container.querySelector("select")!;
  expect(select.value).toBe("savings");
  expect(container.querySelector("tbody")?.textContent).toContain("Example Move");
  expect(container.querySelector("tbody")?.textContent).not.toContain("Example Market");
  await change(select, "checking");
  expect(container.querySelector("tbody")?.textContent).toContain("Example Move");
  expect(container.querySelector("tbody")?.textContent).toContain("Example Market");
  await change(select, "");
  expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
});

it("keeps the account filter available when a preselected account has an empty ledger", async () => {
  await act(async () => root.render(<TransactionsView {...props} transactions={[]} initialAccount="savings" />));
  const select = container.querySelector("select")!;
  expect(select.value).toBe("savings");
  expect(container.textContent).toContain("No transactions yet");
  await change(select, "");
  expect(select.value).toBe("");
  await change(select, "checking");
  expect(select.value).toBe("checking");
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
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("The lines add up to $12.50, not the amount $15.00. Nothing was saved.");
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
  const other = [...form.querySelectorAll("select")].find((select) => select.parentElement?.textContent?.startsWith("To account"))!;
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

it("distinguishes an actual tag named untagged accounts from an account without a tag", async () => {
  await act(async () => root.render(<TransactionsView {...props}
    tags={[{ id: "tag", name: "untagged accounts" }]}
    accounts={[...props.accounts, { id: "same-tag", name: "Example Reserve", tagId: "tag" }]}
  />));
  await click(container.querySelector('button[aria-label="Edit Example Move"]')!);
  const form = container.querySelector('form[aria-label="Edit transaction"]')!;
  expect(form.textContent).toContain("Out of tag “untagged accounts”, into untagged accounts.");
  expect(form.textContent).toContain("It also moves $12.50 of Available from tag “untagged accounts” to untagged accounts.");
  const amount = [...form.querySelectorAll("input")].find((input) => input.parentElement?.textContent === "Amount")!;
  await change(amount, "12.50");
  expect(form.textContent).toContain("Out of untagged accounts, into tag “untagged accounts”.");
  expect(form.textContent).toContain("It also moves $12.50 of Available from untagged accounts to tag “untagged accounts”.");
  const other = [...form.querySelectorAll("select")].find((select) => select.parentElement?.textContent?.startsWith("From account"))!;
  await change(other, "same-tag");
  expect(form.textContent).not.toContain("It also moves");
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

it("preserves exact untouched multiline payees and notes and accepts edited multiline text", async () => {
  const multiline = { ...transaction, payee: "Example\r\nMarket", notes: "First\rSecond\nThird" };
  operations.editTransaction.mockResolvedValue({ ok: true });
  await act(async () => root.render(<TransactionsView {...props} transactions={[multiline]} />));
  await click(button("Edit"));
  const payee = container.querySelector<HTMLTextAreaElement>('textarea[name="payee"]')!;
  const notes = container.querySelector<HTMLTextAreaElement>('textarea[name="notes"]')!;
  expect(payee.value).toBe("Example\nMarket");
  expect(notes.value).toBe("First\nSecond\nThird");
  await click(button("Save"));
  expect(operations.editTransaction).toHaveBeenLastCalledWith("expense", expect.objectContaining({
    payee: multiline.payee, notes: multiline.notes,
  }));
  await click(button("Edit"));
  container.querySelector<HTMLTextAreaElement>('textarea[name="payee"]')!.value = "Revised\nMarket";
  container.querySelector<HTMLTextAreaElement>('textarea[name="notes"]')!.value = "Revised\nNote";
  await click(button("Save"));
  expect(operations.editTransaction).toHaveBeenLastCalledWith("expense", expect.objectContaining({
    payee: "Revised\nMarket", notes: "Revised\nNote",
  }));
});

it("keeps edits and batch actions disabled until a suspended refresh delivers the saved transaction", async () => {
  let deliver!: (snapshot: TransactionsProps) => void;
  const response = new Promise<TransactionsProps>((resolve) => { deliver = resolve; });
  function Harness() {
    const [snapshot, setSnapshot] = useState<TransactionsProps | Promise<TransactionsProps>>(props);
    operations.refresh.mockImplementation(() => startTransition(() => setSnapshot(response)));
    return <TransactionsView {...(snapshot instanceof Promise ? use(snapshot) : snapshot)} />;
  }

  operations.editTransaction.mockResolvedValueOnce({ ok: true });
  await act(async () => root.render(<Suspense fallback={<p>Loading</p>}><Harness /></Suspense>));
  await click(button("Batch 1"));
  await click(button("Edit"));
  const form = container.querySelector('form[aria-label="Edit transaction"]')!;
  await change([...form.querySelectorAll("input")].find((input) => input.parentElement?.textContent === "Amount")!, "-15.00");
  await change(form.querySelector('input[aria-label="Line 1 amount"]')!, "-15.00");
  await click(button("Save"));

  expect(container.querySelector("tbody")?.textContent).toContain("−$12.50");
  expect(button("Edit").disabled).toBe(true);
  expect(button("Batch 1").disabled).toBe(true);
  expect(button("Undo batch").disabled).toBe(true);
  await click(button("Edit"));
  expect(container.querySelector('form[aria-label="Edit transaction"]')).toBeNull();

  const saved = { ...transaction, amountCents: -1500, lines: [{ ...transaction.lines[0], amountCents: -1500 }] };
  await act(async () => deliver({ ...props, transactions: [saved, props.transactions[1]] }));
  expect(container.querySelector("tbody")?.textContent).toContain("−$15.00");
  expect(button("Undo batch").disabled).toBe(false);
  await click(button("Edit"));
  const reopened = container.querySelector('form[aria-label="Edit transaction"]')!;
  expect([...reopened.querySelectorAll("input")].find((input) => input.parentElement?.textContent === "Amount")?.value).toBe("-15.00");
  expect(reopened.querySelector<HTMLInputElement>('input[aria-label="Line 1 amount"]')?.value).toBe("-15.00");
});

it("names an edited member in an undo refusal even when that member was deleted", async () => {
  operations.undoBatch.mockResolvedValue({ error: "This batch cannot be undone because its transactions have changed." });
  await act(async () => root.render(<TransactionsView {...props} batchEdits={{
    batch: { id: "deleted", payee: "Example Deleted Payee", date: "2026-12-12", at: new Date("2026-12-22T15:00:00Z") },
  }} />));
  await click(button("Batch 1"));
  await click(button("Undo batch"));
  await click(button("Undo batch", container.querySelector("dialog")!));
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "This batch can’t be undone because a transaction in it was edited: Example Deleted Payee, Dec 12. Nothing changed.",
  );
  expect(container.querySelector("tbody")?.textContent).not.toContain("Edited");
});

it("expands every split line in order with signed amounts and collapses without opening the editor", async () => {
  const split: Transaction = {
    ...transaction, id: "split", payee: "Example Split", amountCents: -1250,
    lines: [
      { transactionId: "split", position: 0, envelopeId: "groceries", amountCents: -1500 },
      { transactionId: "split", position: 1, envelopeId: null, amountCents: 500 },
      { transactionId: "split", position: 2, envelopeId: "supplies", amountCents: -250 },
    ],
  };
  await act(async () => root.render(<TransactionsView {...props}
    categories={[...props.categories, { id: "supplies", path: "Supplies" }]}
    transactions={[split, ...props.transactions]} />));
  const rows = () => [...container.querySelectorAll("tbody tr")];
  const row = rows().find((item) => item.querySelector("th")?.textContent === "Example Split")!;
  const cell = row.querySelectorAll("td")[3];
  const originalOrder = rows().map((item) => item.querySelector("th")?.textContent);
  expect(cell.textContent).toBe("Food › Groceries −$15.00and 2 more lines");
  expect(container.querySelectorAll("button[aria-expanded]")).toHaveLength(1);
  expect(button("and 2 more lines", row).getAttribute("aria-expanded")).toBe("false");
  await click(button("and 2 more lines", row));
  expect(cell.textContent).toBe("Food › Groceries −$15.00Available $5.00Supplies −$2.50Hide lines");
  expect(button("Hide lines", row).getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector('form[aria-label="Edit transaction"]')).toBeNull();
  expect(rows().map((item) => item.querySelector("th")?.textContent)).toEqual(originalOrder);
  await click(button("Hide lines", row));
  expect(cell.textContent).toBe("Food › Groceries −$15.00and 2 more lines");
  expect(button("and 2 more lines", row).getAttribute("aria-expanded")).toBe("false");
});

it("tracks disclosures by transaction across filters and resets them on remount", async () => {
  const split: Transaction = {
    ...transaction, id: "split", payee: "First Split",
    lines: [
      { transactionId: "split", position: 0, envelopeId: "groceries", amountCents: -100 },
      { transactionId: "split", position: 1, envelopeId: null, amountCents: -200 },
      { transactionId: "split", position: 2, envelopeId: "groceries", amountCents: -950 },
    ],
  };
  const second: Transaction = { ...split, id: "second", payee: "Second Split", accountId: "savings",
    lines: split.lines.map((line) => ({ ...line, transactionId: "second" })) };
  const twoLines: Transaction = { ...split, id: "two", payee: "Two Lines", amountCents: -300, lines: split.lines.slice(0, 2).map((line) => ({ ...line, transactionId: "two" })) };
  const viewProps = { ...props, transactions: [split, second, twoLines] };
  await act(async () => root.render(<TransactionsView {...viewProps} />));
  const row = (name: string) => [...container.querySelectorAll("tbody tr")].find((item) => item.querySelector("th")?.textContent === name)!;
  expect(row("Two Lines").textContent).toContain("Food › Groceries $1.00Available $2.00");
  expect(row("Two Lines").querySelector("button[aria-expanded]")).toBeNull();
  await click(button("and 2 more lines", row("First Split")));
  expect(row("First Split").textContent).toContain("Food › Groceries $1.00Available $2.00Food › Groceries $9.50");
  expect(button("and 2 more lines", row("Second Split")).getAttribute("aria-expanded")).toBe("false");
  await change(container.querySelector("select")!, "savings");
  expect(row("First Split")).toBeUndefined();
  await change(container.querySelector("select")!, "");
  expect(button("Hide lines", row("First Split")).getAttribute("aria-expanded")).toBe("true");
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(<TransactionsView {...viewProps} />));
  expect(button("and 2 more lines", row("First Split")).getAttribute("aria-expanded")).toBe("false");
});
