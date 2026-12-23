// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const navigation = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
vi.mock("./actions", () => ({ submitMarkEntered: vi.fn(), submitRecordPayment: vi.fn() }));
import { submitMarkEntered, submitRecordPayment } from "./actions";
import { Split } from "./split-view";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
const writeText = vi.fn();
const props = (): ComponentProps<typeof Split> => ({
  card: { id: "example-card", name: "Example Amex", format: "amex" },
  run: { id: "example-run", cardId: "example-card", uploadedAt: new Date("2026-11-15T02:00:00Z"), balanceCents: 5867, doneAt: null, recordedPaymentId: null, openTotalCents: 5867, differenceCents: 0, step: "Split ready" },
  categories: [
    { id: "negative", path: "Food › Dining", folderId: "food", group: "Food", amountCents: -2545 },
    { id: "root", path: "Allowance", folderId: null, group: null, amountCents: 8412 },
  ], totalCents: 5867, inLedgerRange: true,
  paymentOptions: {
    accounts: [{ id: "checking", name: "Example checking", kind: "checking" }, { id: "savings", name: "Example savings", kind: "savings" }],
    tags: [{ id: "personal", name: "Personal" }], defaultAccountId: "checking", defaultTagId: "personal",
  },
  payment: null,
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-23T17:00:00Z"));
  navigation.refresh.mockReset(); writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  vi.mocked(submitMarkEntered).mockReset().mockResolvedValue({ kind: "conflict" });
  vi.mocked(submitRecordPayment).mockReset().mockResolvedValue({ ok: true, id: "payment" });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); });
const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === text)!;
async function click(element: HTMLElement) { await act(async () => element.click()); }

describe("mounted Split interactions", () => {
  it("copies exactly the listed paths and plain decimal amounts separated by tabs and newlines", async () => {
    await act(async () => root.render(<Split {...props()} />));
    expect(container.textContent).toContain("Example Amex: split");
    expect(container.querySelector('section[aria-label="Current balance"]')!.textContent).toBe("Current balance$58.67");
    expect(container.querySelector("tfoot")!.textContent).toBe("Total$58.67");
    expect(container.querySelector('a[href="/cards/example-card/categorize"]')!.textContent).toBe("Back to categorize");
    await click(button("Copy all"));
    expect(writeText).toHaveBeenCalledExactlyOnceWith("Food › Dining\t-25.45\nAllowance\t84.12");
    expect(container.querySelector('[role="status"]')!.textContent).toBe("Copied");
  });
  it("keeps totals and copying at Done while hiding the completion action", async () => {
    const done = props(); done.run = { ...done.run, step: "Done", doneAt: new Date("2026-11-16T00:00:00Z") };
    await act(async () => root.render(<Split {...done} />));
    expect(button("Mark entered in Goodbudget")).toBeUndefined();
    expect(container.querySelector("tbody")!.textContent).toContain("Food › Dining−$25.45");
    expect(container.querySelector('a[href="/cards/example-card/categorize"]')).toBeTruthy();
    await click(button("Copy all")); expect(writeText).toHaveBeenCalledWith("Food › Dining\t-25.45\nAllowance\t84.12");
  });
  it("reports clipboard failure and retries without claiming success", async () => {
    writeText.mockRejectedValueOnce(new Error("Synthetic clipboard denial"));
    await act(async () => root.render(<Split {...props()} />));
    await click(button("Copy all"));
    expect(container.querySelector('[role="alert"]')!.textContent).toBe("Unable to copy the split. Please try again.");
    expect(container.querySelector('[role="status"]')!.textContent).toBe("");
    await click(button("Copy all")); expect(container.querySelector('[role="status"]')!.textContent).toBe("Copied");
  });
  it("submits the rendered run precondition once and refreshes a rejected stale split", async () => {
    let finish!: (value: Awaited<ReturnType<typeof submitMarkEntered>>) => void;
    vi.mocked(submitMarkEntered).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await act(async () => root.render(<Split {...props()} />));
    await click(button("Mark entered in Goodbudget"));
    expect(button("Mark entered in Goodbudget").disabled).toBe(true);
    await click(button("Mark entered in Goodbudget"));
    expect(submitMarkEntered).toHaveBeenCalledExactlyOnceWith("example-card", "example-run");
    await act(async () => finish({ kind: "conflict" }));
    expect(navigation.refresh).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="alert"]')!.textContent).toBe("This run has changed. Review the current split before marking it entered.");
    expect(button("Mark entered in Goodbudget").disabled).toBe(false);
  });
});


describe("Split payment panel", () => {
  async function openPanel(input = props()) {
    await act(async () => root.render(<Split {...input} />));
    await click(button("Record payment"));
  }
  it("opens with defaults and retains changed values when a payment is refused", async () => {
    await openPanel();
    const [account, tag] = container.querySelectorAll("select");
    const date = container.querySelector('input[type="date"]') as HTMLInputElement;
    expect([account.value, date.value, tag.value]).toEqual(["checking", "2026-12-23", "personal"]);
    await act(async () => {
      account.value = "savings"; account.dispatchEvent(new Event("change", { bubbles: true }));
      tag.value = ""; tag.dispatchEvent(new Event("change", { bubbles: true }));
    });
    vi.mocked(submitRecordPayment).mockResolvedValueOnce({ error: "Refused payment" });
    await click(button("Record $58.67"));
    expect(submitRecordPayment).toHaveBeenCalledWith("example-card", "example-run", { accountId: "savings", date: "2026-12-23", tagId: null });
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Refused payment");
    expect([account.value, date.value, tag.value]).toEqual(["savings", "2026-12-23", ""]);
    vi.mocked(submitRecordPayment).mockRejectedValueOnce(new Error("Synthetic failure"));
    await click(button("Record $58.67"));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Unable to record");
    expect([account.value, date.value, tag.value]).toEqual(["savings", "2026-12-23", ""]);
    await click(button("Record $58.67"));
    expect(navigation.refresh).toHaveBeenCalledOnce();
  });
  it("requires an account and explains why a split cannot be recorded", async () => {
    const input = props(); input.paymentOptions.defaultAccountId = null;
    await openPanel(input);
    expect(button("Record $58.67").disabled).toBe(true);
    await click(button("Cancel"));
    input.paymentOptions.accounts = [];
    await openPanel(input);
    expect(container.textContent).toContain("Add a checking or savings account");
    expect(button("Record $58.67").disabled).toBe(true);
    await click(button("Cancel"));
    const credit = props(); credit.totalCents = -100;
    await openPanel(credit);
    expect(container.textContent).toContain("A payment requires a positive split total.");
    expect(button("Record −$1.00").disabled).toBe(true);
  });
  it("replaces the form with current recorded details and keeps Goodbudget action", async () => {
    const input = props();
    input.payment = { amountCents: -6000, accountName: "Example savings", date: "2026-12-22", lineCount: 3, tagName: "Personal", recordedAt: new Date("2026-12-23T17:05:00Z") };
    await act(async () => root.render(<Split {...input} />));
    expect(container.textContent).toContain("$60.00 from Example savings on Dec 22, 2026, with 3 split lines, tagged Personal. Recorded Dec 23 at 11:05 AM.");
    expect(container.querySelector('a[href="/transactions"]')?.textContent).toBe("View in Transactions");
    expect(button("Payment recorded").disabled).toBe(true);
    expect(button("Mark entered in Goodbudget")).toBeTruthy();
    expect(container.querySelector("form")).toBeNull();
    input.payment = { ...input.payment, amountCents: 6000 };
    await act(async () => root.render(<Split {...input} />));
    expect(container.textContent).toContain("$60.00 to Example savings");
    expect(container.textContent).not.toContain("$60.00 from Example savings");
  });
  it("uses Chicago's current date when opened after midnight and preserves an edited date", async () => {
    vi.setSystemTime(new Date("2026-12-24T05:59:00Z"));
    await act(async () => root.render(<Split {...props()} />));
    vi.setSystemTime(new Date("2026-12-24T06:01:00Z"));
    await click(button("Record payment"));
    const date = container.querySelector('input[type="date"]') as HTMLInputElement;
    expect(date.value).toBe("2026-12-24");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(date, "2026-12-22");
      date.dispatchEvent(new Event("input", { bubbles: true }));
    });
    vi.mocked(submitRecordPayment).mockResolvedValueOnce({ error: "Refused payment" });
    await click(button("Record $58.67"));
    expect(submitRecordPayment).toHaveBeenCalledWith("example-card", "example-run", { accountId: "checking", date: "2026-12-22", tagId: "personal" });
    expect(date.value).toBe("2026-12-22");
  });
  it("keeps oversized category amounts exact for display and copying and refuses recording", async () => {
    const input = props();
    input.inLedgerRange = false;
    input.categories[0].amountCents = BigInt("9007199254740993");
    input.categories[1].amountCents = -9007199254740991;
    input.totalCents = 2;
    await openPanel(input);
    expect(container.textContent).toContain("$90,071,992,547,409.93");
    expect(container.textContent).toContain("A split amount is outside the supported ledger range.");
    expect(button("Record $0.02").disabled).toBe(true);
    await click(button("Copy all"));
    expect(writeText).toHaveBeenCalledWith("Food › Dining\t90071992547409.93\nAllowance\t-90071992547409.91");
  });
});
