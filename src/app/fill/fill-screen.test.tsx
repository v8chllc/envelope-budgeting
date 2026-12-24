// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FillView } from "@/server/fill-operations-db";
import { FillScreen } from "./fill-screen";
import { BudgetSettings } from "../settings/budget/budget-settings";

const actions = vi.hoisted(() => ({ saveFill: vi.fn(), saveTarget: vi.fn(), saveSetting: vi.fn(), push: vi.fn(), refresh: vi.fn() }));
vi.mock("@/server/fill-operations", () => ({
  saveFillAction: actions.saveFill, saveFillTargetAction: actions.saveTarget, saveFillsPerMonthAction: actions.saveSetting,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: actions.push, refresh: actions.refresh }) }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const target = { envelopeId: "shared", effectiveDate: "2026-12-01", amountCents: 1001, cadence: "monthly" as const, dueDate: null, startDate: null };
const view: FillView = {
  today: "2026-12-21", availableCents: 2000, fillsPerMonth: 2, folders: [],
  deposits: [{ id: "deposit", date: "2026-12-20", payee: "Example deposit", amountCents: 900, accountId: "bank", tagId: "biz" }],
  envelopes: [
    { id: "a", folderId: null, name: "A other", balanceCents: 0, tagIds: ["home"], targets: [{ ...target, envelopeId: "a" }] },
    { id: "shared", folderId: null, name: "Shared", balanceCents: -1, tagIds: ["biz", "home"], targets: [target] },
    { id: "biz", folderId: null, name: "Business", balanceCents: 0, tagIds: ["biz"], targets: [{ ...target, envelopeId: "biz", amountCents: 100 }] },
  ],
  tags: [{ tagId: "biz", name: "biz", availableCents: 1900 }, { tagId: "home", name: "home", availableCents: 100 }],
  accounts: [{ id: "bank", name: "Business checking", kind: "checking", tagId: "biz", userId: "owner" },
    { id: "home-bank", name: "Home savings", kind: "savings", tagId: "home", userId: "owner" }],
};
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.resetAllMocks();
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const input = (label: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const button = (name: string) => [...container.querySelectorAll("button")].find((item) => item.textContent!.startsWith(name))!;
const summary = (name: string) => container.querySelector(`section[aria-label="${name}"]`)!.textContent!;
const field = (name: string) => [...container.querySelectorAll("label")].find((item) => item.textContent === name)!.querySelector("input")!;
async function change(element: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLInputElement ? "input" : "change", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function render(value = view) { await act(async () => root.render(<FillScreen view={value} />)); }

it("starts from a deposit, prioritizes its tag, includes all hidden rows in exact live totals and warns but saves across tags", async () => {
  await render();
  await change(container.querySelector<HTMLSelectElement>("#fill-source")!, "deposit");
  expect(field("Name").value).toBe("Example deposit deposit");
  expect(field("Date").value).toBe("2026-12-20");
  expect([...container.querySelectorAll("input[aria-label^='Amount']")].map((element) => element.getAttribute("aria-label"))).toEqual(["Amount for Business", "Amount for Shared", "Amount for A other"]);
  expect(input("Amount for Shared").value).toBe("5.01");
  expect(input("Amount for Business").value).toBe("0.50");
  expect(input("Amount for A other").value).toBe("0.00");
  expect(summary("Deposit")).toContain("$9.00");
  expect(summary("Available after fill")).toContain("$14.49");
  expect(summary("Left from deposit")).toContain("$3.49");
  expect(container.textContent).toContain("home is $1.50 short: transfer $1.50 from Business checking to Home savings");
  await change(input("Amount for A other"), "1.00");
  await change(container.querySelector<HTMLSelectElement>("#fill-tag")!, "biz");
  expect(input("Amount for A other")).toBeNull();
  await change(input("Amount for Shared"), "6.02");
  expect(summary("Assigned")).toContain("$7.52");
  expect(summary("Left from deposit")).toContain("$1.48");
  expect(summary("Available after fill")).toContain("$12.48");
  expect(summary("Available after fill")).toContain("biz $15.48");
  expect(summary("Available after fill")).toContain("home −$3.00");
  actions.saveFill.mockResolvedValueOnce({ error: "The fill exceeds Available." }).mockResolvedValueOnce({ ok: true, id: "fill" });
  await click(button("Save fill"));
  expect(container.textContent).toContain("The fill exceeds Available.");
  expect(input("Amount for Shared").value).toBe("6.02");
  expect(actions.push).not.toHaveBeenCalled();
  await click(button("Save fill"));
  expect(actions.saveFill).toHaveBeenLastCalledWith(expect.objectContaining({ depositId: "deposit", lines: expect.arrayContaining([{ envelopeId: "a", amountCents: 100 }]) }));
  expect(actions.push).toHaveBeenCalledWith("/");
});

it("starts by hand with zeros and applies proposals only to visible untouched amounts, including preserving explicitly typed zero", async () => {
  await render();
  expect(field("Date").value).toBe(view.today);
  expect(input("Amount for Shared").value).toBe("0.00");
  await change(field("Name"), "Example manual");
  await change(input("Amount for Business"), "1.00");
  await change(container.querySelector<HTMLSelectElement>("#fill-tag")!, "biz");
  await click(button("Use proposals"));
  expect(input("Amount for Business").value).toBe("1.00");
  expect(input("Amount for Shared").value).toBe("5.01");
  await change(input("Amount for Shared"), "0");
  await change(container.querySelector<HTMLSelectElement>("#fill-tag")!, "");
  await click(button("Use proposals"));
  expect(input("Amount for Shared").value).toBe("0");
  expect(input("Amount for A other").value).toBe("5.01");
  await change(input("Amount for Business"), "30.00");
  expect(container.textContent).toContain("more than you have in Available");
  expect(button("Save fill").disabled).toBe(true);
});

it("saves a dated target immediately, recalculates untouched amounts and preserves manual amounts", async () => {
  await render();
  await change(field("Date"), "2026-12-22");
  await click(container.querySelector<HTMLElement>('[aria-label="Edit target for Shared"]')!);
  await change(input("Target"), "20.00");
  actions.saveTarget.mockResolvedValueOnce({ ok: true, target: { ...target, effectiveDate: "2026-12-22", amountCents: 2000 } });
  await click(button("Save target"));
  expect(actions.saveTarget).toHaveBeenCalledWith(expect.objectContaining({ envelopeId: "shared", effectiveDate: "2026-12-22", amountCents: 2000 }));
  expect(input("Amount for Shared").value).toBe("10.00");
  await change(input("Amount for Shared"), "1.25");
  await click(container.querySelector<HTMLElement>('[aria-label="Edit target for Shared"]')!);
  await change(input("Target"), "40.00");
  actions.saveTarget.mockResolvedValueOnce({ ok: true, target: { ...target, effectiveDate: "2026-12-22", amountCents: 4000 } });
  await click(button("Save target"));
  expect(input("Amount for Shared").value).toBe("1.25");
  await change(field("Date"), "2026-12-21");
  expect(container.textContent).toContain("$10.01");
  expect(input("Amount for Shared").value).toBe("1.25");
});

it("falls back to by hand without unused deposits and renders saved Budget setting with validation", async () => {
  await render({ ...view, deposits: [] });
  expect(container.querySelector<HTMLSelectElement>("#fill-source")!.options).toHaveLength(1);
  expect(input("Amount for Shared").value).toBe("0.00");
  await act(async () => root.render(<BudgetSettings fillsPerMonth={2} />));
  const setting = container.querySelector<HTMLInputElement>("#fills-per-month")!;
  expect(setting.value).toBe("2");
  await change(setting, "1.5");
  await click(button("Save"));
  expect(container.textContent).toContain("Enter a whole number");
  expect(actions.saveSetting).not.toHaveBeenCalled();
  await change(setting, "3");
  actions.saveSetting.mockResolvedValue({ ok: true });
  await click(button("Save"));
  expect(actions.saveSetting).toHaveBeenCalledWith(3);
  expect(container.textContent).toContain("With 3 fills a month");
});

it("preserves a target draft until saved or canceled, then restores filtering", async () => {
  await render();
  const filter = container.querySelector<HTMLSelectElement>("#fill-tag")!;
  const source = container.querySelector<HTMLSelectElement>("#fill-source")!;
  await click(container.querySelector<HTMLElement>('[aria-label="Edit target for A other"]')!);
  await change(input("Target"), "13.50");
  expect(filter.disabled).toBe(true);
  expect(source.disabled).toBe(true);
  expect(field("Date").disabled).toBe(true);
  expect(container.querySelector<HTMLButtonElement>('[aria-label="Edit target for Shared"]')!.disabled).toBe(true);
  expect(container.textContent).toContain("Save or cancel the target edit before changing the filter.");
  expect(input("Target").value).toBe("13.50");
  actions.saveTarget.mockResolvedValueOnce({ ok: true, target: { ...target, envelopeId: "a", effectiveDate: view.today, amountCents: 1350 } });
  await click(button("Save target"));
  expect(actions.saveTarget).toHaveBeenCalledWith(expect.objectContaining({ envelopeId: "a", amountCents: 1350 }));
  expect(filter.disabled).toBe(false);
  await change(filter, "biz");
  expect(input("Amount for A other")).toBeNull();
  await click(container.querySelector<HTMLElement>('[aria-label="Edit target for Shared"]')!);
  await change(input("Target"), "25.00");
  expect(filter.disabled).toBe(true);
  await click(button("Cancel"));
  expect(filter.disabled).toBe(false);
  expect(input("Target")).toBeNull();
});
