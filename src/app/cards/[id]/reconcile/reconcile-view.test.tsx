// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const navigation = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
vi.mock("@/server/run-operations", () => ({ setRowOpen: vi.fn(), updateRunBalance: vi.fn() }));
import { setRowOpen, updateRunBalance } from "@/server/run-operations";
import { Reconcile } from "./reconcile-view";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
const props = (): ComponentProps<typeof Reconcile> => ({
  card: { id: "example-card", name: "Example Amex", format: "amex" },
  run: { id: "example-run", cardId: "example-card", uploadedAt: new Date("2026-11-15T02:00:00Z"), balanceCents: 1000, doneAt: null, recordedPaymentId: null },
  rows: Array.from({ length: 23 }, (_, i) => ({ id: `row-${i}`, runId: "example-run", position: i + 1, date: "2026-11-14", description: `Example merchant ${i}`, amountCents: i === 1 ? -250 : 1000, open: false, envelopeId: null, categorySource: null })),
});
beforeEach(() => {
  navigation.refresh.mockReset();
  vi.mocked(setRowOpen).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(updateRunBalance).mockReset().mockImplementation(async (_id, value) => value === "unreadable" || value === "" ? { error: { kind: "balance_error" } } : { ok: true });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === text)!;
const boxes = () => [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
const tile = (name: string) => container.querySelector(`section[aria-label="${name}"]`)!.textContent;
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function enter(value: string) {
  const input = container.querySelector<HTMLInputElement>("#reconcile-balance")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("mounted Reconcile interactions", () => {
  it("saves live ticks, reveals all 23 rows, and saves or validates the balance without losing ticks", async () => {
    await act(async () => root.render(<Reconcile {...props()} />));
    expect(boxes()).toHaveLength(10);
    expect(container.textContent).toContain("Showing 10 of 23 rows");
    expect(boxes().every((box) => !box.checked && box.parentElement!.textContent === "Not open")).toBe(true);
    expect(button("Continue to categorize").disabled).toBe(true);
    await click(boxes()[0]);
    expect(setRowOpen).toHaveBeenLastCalledWith("example-card", "row-0", true);
    expect(boxes()[0].parentElement!.textContent).toBe("Open");
    expect(tile("Open total")).toBe("Open total$10.00");
    expect(tile("Difference")).toBe("Difference$0.00");
    expect(container.querySelector('a[href="/cards/example-card/categorize"]')!.textContent).toBe("Continue to categorize");
    await click(boxes()[0]);
    expect(setRowOpen).toHaveBeenLastCalledWith("example-card", "row-0", false);
    expect(boxes()[0].parentElement!.textContent).toBe("Not open");
    expect(tile("Open total")).toBe("Open total$0.00");
    expect(tile("Difference")).toBe("Difference$10.00");
    expect(button("Continue to categorize").disabled).toBe(true);
    await click(boxes()[0]);
    await click(button("Load more"));
    expect(boxes()).toHaveLength(20); expect(container.textContent).toContain("Showing 20 of 23 rows");
    expect(boxes()[0].checked).toBe(true);
    await click(button("Load more"));
    expect(boxes()).toHaveLength(23); expect(container.textContent).toContain("Showing 23 of 23 rows");
    expect(button("Load more")).toBeUndefined(); expect(boxes()[0].checked).toBe(true);
    await click(button("Edit"));
    expect(container.querySelector<HTMLInputElement>("#reconcile-balance")!.value).toBe("10.00");
    expect(button("Done")).toBeTruthy();
    await enter("unreadable"); await click(button("Done"));
    expect(updateRunBalance).toHaveBeenLastCalledWith("example-card", "unreadable", "example-run");
    expect(container.querySelector('[role="alert"]')!.textContent).toBe("Enter the card balance, such as 1,820.35.");
    expect(tile("Difference")).toBe("Difference$0.00"); expect(boxes()[0].checked).toBe(true);
    await enter("1,820.35"); await click(button("Done"));
    expect(updateRunBalance).toHaveBeenLastCalledWith("example-card", "1,820.35", "example-run");
    expect(tile("Card balance")).toBe("Card balanceEdit$1,820.35");
    expect(tile("Difference")).toBe("Difference$1,810.35");
    expect(boxes()[0].checked).toBe(true); expect(button("Continue to categorize").disabled).toBe(true);
    await click(button("Edit")); await enter("-12.50"); await click(button("Done"));
    expect(tile("Card balance")).toBe("Card balanceEdit−$12.50");
    expect(tile("Difference")).toBe("Difference−$22.50");
  });

  it("reports a balance snapshot conflict and refreshes the editor without applying the stale balance", async () => {
    vi.mocked(updateRunBalance).mockResolvedValueOnce({ error: { kind: "conflict" } });
    await act(async () => root.render(<Reconcile key="example-run" {...props()} />));
    await click(button("Edit")); await enter("999.00"); await click(button("Done"));
    expect(updateRunBalance).toHaveBeenCalledWith("example-card", "999.00", "example-run");
    expect(container.querySelector('[role="alert"]')!.textContent).toBe("This card has a new upload. Your balance was not saved.");
    expect(navigation.refresh).toHaveBeenCalledTimes(1);
    expect(container.querySelector("#reconcile-balance")).toBeNull();
    expect(tile("Card balance")).toBe("Card balanceEdit$10.00");
    const replacement = props(); replacement.run.id = "replacement-run"; replacement.run.balanceCents = 2000;
    replacement.rows.forEach((row) => { row.runId = "replacement-run"; });
    replacement.rows[0].open = true;
    await act(async () => root.render(<Reconcile key="replacement-run" {...replacement} />));
    expect(tile("Card balance")).toBe("Card balanceEdit$20.00");
    expect(boxes()[0].checked).toBe(true); expect(tile("Difference")).toBe("Difference$10.00");
    await click(button("Edit"));
    expect(container.querySelector<HTMLInputElement>("#reconcile-balance")!.value).toBe("20.00");
    await enter("25.00"); await click(button("Done"));
    expect(updateRunBalance).toHaveBeenLastCalledWith("example-card", "25.00", "replacement-run");
  });

  it("applies refreshed same-run values while retaining editor and row count", async () => {
    const initial = props();
    await act(async () => root.render(<Reconcile {...initial} />));
    await click(button("Load more")); await click(button("Edit")); await enter("12.34");
    const refreshed = props(); refreshed.run.balanceCents = 2000; refreshed.rows[0].open = true;
    await act(async () => root.render(<Reconcile {...refreshed} />));
    expect(boxes()).toHaveLength(20); expect(boxes()[0].checked).toBe(true);
    expect(container.querySelector<HTMLInputElement>("#reconcile-balance")!.value).toBe("12.34");
    expect(tile("Difference")).toBe("Difference$10.00");
    expect(button("Continue to categorize").disabled).toBe(true);
  });

  it("falls back to the latest confirmed tick when a pending tick fails", async () => {
    let finish!: (value: Awaited<ReturnType<typeof setRowOpen>>) => void;
    vi.mocked(setRowOpen).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const initial = props(); initial.rows[0].open = true;
    await act(async () => root.render(<Reconcile {...initial} />));
    await click(boxes()[0]);
    const refreshed = props();
    await act(async () => root.render(<Reconcile {...refreshed} />));
    expect(boxes()[0].checked).toBe(false);
    await act(async () => finish({ error: { kind: "not_found" } }));
    expect(boxes()[0].checked).toBe(false);
    expect(tile("Difference")).toBe("Difference$10.00");
    expect(button("Continue to categorize").disabled).toBe(true);
  });

  it("computes large cancelling amounts exactly", async () => {
    const data = props(); data.run.balanceCents = 1;
    [9007199254740991, 2, -9007199254740991].forEach((amount, i) => { data.rows[i].amountCents = amount; data.rows[i].open = true; });
    await act(async () => root.render(<Reconcile {...data} />));
    expect(tile("Open total")).toBe("Open total$0.02");
    expect(tile("Difference")).toBe("Difference−$0.01");
    expect(button("Continue to categorize").disabled).toBe(true);
  });

  it("shows optimistic totals while saving, prevents overlapping writes and restores rejected ticks", async () => {
    let finish!: (value: Awaited<ReturnType<typeof setRowOpen>>) => void;
    vi.mocked(setRowOpen).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await act(async () => root.render(<Reconcile {...props()} />));
    await click(boxes()[0]);
    expect(tile("Difference")).toBe("Difference$0.00");
    expect(boxes()[0].checked).toBe(true); expect(boxes().every((box) => box.disabled)).toBe(true);
    expect(button("Edit").disabled).toBe(true); expect(button("Continue to categorize").disabled).toBe(true);
    await click(boxes()[1]); expect(setRowOpen).toHaveBeenCalledTimes(1);
    await act(async () => finish({ error: { kind: "not_found" } }));
    expect(boxes()[0].checked).toBe(false); expect(tile("Difference")).toBe("Difference$10.00");
    expect(container.querySelector('[role="alert"]')!.textContent).toBe("Unable to save this row. Please try again.");
    expect(boxes()[0].disabled).toBe(false);
  });
});
