// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const navigation = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
vi.mock("@/server/run-operations", () => ({ setRowEnvelope: vi.fn() }));
import { setRowEnvelope } from "@/server/run-operations";
import { Categorize } from "./categorize-view";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
const props = (): ComponentProps<typeof Categorize> => ({
  card: { id: "example-card", name: "Example Amex", format: "amex" },
  rows: [
    { id: "row-a", runId: "example-run", position: 1, date: "2026-11-14", description: "Example market", amountCents: 8412, open: true, envelopeId: "root" },
    { id: "row-b", runId: "example-run", position: 2, date: "2026-11-13", description: "Example refund", amountCents: -2545, open: true, envelopeId: null },
  ],
  categories: [
    { id: "root", path: "Allowance", folderId: null, group: null },
    { id: "dining", path: "Food › Dining", folderId: "food", group: "Food" },
    { id: "groceries", path: "Food › Groceries", folderId: "food", group: "Food" },
    { id: "archive", path: "Food › Archive › Other", folderId: "archive", group: "Food › Archive" },
  ],
});
beforeEach(() => {
  navigation.refresh.mockReset(); vi.mocked(setRowEnvelope).mockReset().mockResolvedValue({ ok: true });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === text)!;
const picker = (description: string) => container.querySelector<HTMLButtonElement>(`button[aria-label^="Category for ${description}:"]`)!;
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function search(value: string) {
  const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("mounted Categorize interactions", () => {
  it("searches paths without case sensitivity and saves a choice with a live count and Split link", async () => {
    await act(async () => root.render(<Categorize {...props()} />));
    expect(container.textContent).toContain("Example Amex: categorize");
    expect(container.textContent).toContain("1 of 2 open rows categorized");
    expect(container.textContent).toContain("$84.12"); expect(container.textContent).toContain("−$25.45");
    expect(button("Continue to split").disabled).toBe(true);
    expect(container.querySelector('a[href="/cards/example-card/reconcile"]')!.textContent).toBe("Back to reconcile");
    await click(picker("Example refund"));
    expect(container.querySelector('label')!.textContent).toBe("Search categories");
    const groups = [...container.querySelectorAll('section')];
    expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual(["Top-level categories", "Food", "Food › Archive"]);
    expect(groups[0].querySelector("h2")).toBeNull();
    expect([...container.querySelectorAll('h2')].map((heading) => heading.textContent)).toEqual(["Food", "Food › Archive"]);
    await search("fOoD › gRo");
    expect(button("Food › Dining")).toBeUndefined(); expect(container.querySelector('section[aria-label="Top-level categories"]')).toBeNull();
    expect(button("Food › Groceries")).toBeTruthy();
    await click(button("Food › Groceries"));
    expect(setRowEnvelope).toHaveBeenCalledWith("example-card", "row-b", "groceries");
    expect(picker("Example refund").textContent).toBe("Food › Groceries");
    expect(container.textContent).toContain("2 of 2 open rows categorized");
    expect(container.querySelector('input[type="search"]')).toBeNull();
    expect(container.querySelector('a[href="/cards/example-card/split"]')!.textContent).toBe("Continue to split");
    expect(navigation.refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps folders with identical display paths separate and preserves their option order", async () => {
    const data: ComponentProps<typeof Categorize> = { ...props(), categories: [
      { id: "root", path: "Allowance", folderId: null, group: null },
      { id: "nested", path: "Food › Fruit › Apples", folderId: "nested-fruit", group: "Food › Fruit" },
      { id: "between", path: "Food › Vegetables › Carrots", folderId: "vegetables", group: "Food › Vegetables" },
      { id: "flat", path: "Food › Fruit › Pears", folderId: "flat-fruit", group: "Food › Fruit" },
    ] };
    await act(async () => root.render(<Categorize {...data} />));
    await click(picker("Example refund"));
    const groups = [...container.querySelectorAll("section")];
    expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual(["Top-level categories", "Food › Fruit", "Food › Vegetables", "Food › Fruit"]);
    expect(groups.map((group) => [...group.querySelectorAll("button")].map((item) => item.textContent))).toEqual([
      ["Allowance"], ["Food › Fruit › Apples"], ["Food › Vegetables › Carrots"], ["Food › Fruit › Pears"],
    ]);
  });

  it("removes unmatched root choices when a folder is named top-level", async () => {
    const data: ComponentProps<typeof Categorize> = { ...props(), categories: [
      { id: "root", path: "Allowance", folderId: null, group: null },
      { id: "alpha", path: "Alpha › Shared", folderId: "alpha", group: "Alpha" },
      { id: "named-root", path: "top-level › Shared", folderId: "top-level", group: "top-level" },
    ] };
    await act(async () => root.render(<Categorize {...data} />));
    await click(picker("Example refund"));
    await search("shared");
    expect([...container.querySelectorAll("section button")].map((item) => item.textContent)).toEqual(["Alpha › Shared", "top-level › Shared"]);
    expect(container.querySelector('section[aria-label="Top-level categories"]')).toBeNull();
    await search("");
    expect([...container.querySelectorAll("section button")].map((item) => item.textContent)).toEqual(["Allowance", "Alpha › Shared", "top-level › Shared"]);
  });

  it("matches Unicode case-equivalent prefixes while treating search punctuation literally", async () => {
    const data: ComponentProps<typeof Categorize> = { ...props(), categories: [
      { id: "greek", path: "ΟΣΑ", folderId: null, group: null },
      { id: "literal", path: "Example [a].* (gift) \\ fund", folderId: null, group: null },
    ] };
    await act(async () => root.render(<Categorize {...data} />));
    await click(picker("Example refund"));
    for (const query of ["ΟΣ", "ος", "οσ"]) {
      await search(query);
      expect([...container.querySelectorAll("section button")].map((item) => item.textContent)).toEqual(["ΟΣΑ"]);
    }
    for (const query of ["[a].*", "(GIFT)", "\\"]) {
      await search(query);
      expect([...container.querySelectorAll("section button")].map((item) => item.textContent)).toEqual(["Example [a].* (gift) \\ fund"]);
    }
    await search("[missing]");
    expect(container.textContent).toContain("No categories found.");
  });

  it("keeps a picker usable after pasting a long literal search query", async () => {
    await act(async () => root.render(<Categorize {...props()} />));
    await click(picker("Example refund"));
    await search("A".repeat(40_000));
    expect(container.textContent).toContain("No categories found.");
    expect(container.querySelector('input[type="search"]')).toBeTruthy();
    await search("groceries");
    expect(button("Food › Groceries")).toBeTruthy();
    await click(button("Food › Groceries"));
    expect(picker("Example refund").textContent).toBe("Food › Groceries");
    expect(container.textContent).toContain("2 of 2 open rows categorized");
    expect(container.querySelector('a[href="/cards/example-card/split"]')).toBeTruthy();
  });

  it("keeps the saved assignment and count while pending or rejected and prevents overlapping writes", async () => {
    let finish!: (value: Awaited<ReturnType<typeof setRowEnvelope>>) => void;
    vi.mocked(setRowEnvelope).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await act(async () => root.render(<Categorize {...props()} />));
    await click(picker("Example refund")); await click(button("Food › Dining"));
    expect(picker("Example refund").textContent).toBe("Choose a category");
    expect(container.textContent).toContain("1 of 2 open rows categorized");
    expect(picker("Example market").disabled).toBe(true);
    expect(button("Food › Groceries").disabled).toBe(true); expect(button("Continue to split").disabled).toBe(true);
    await click(button("Food › Groceries")); expect(setRowEnvelope).toHaveBeenCalledTimes(1);
    await act(async () => finish({ error: { kind: "not_found" } }));
    expect(container.querySelector('[role="alert"]')!.textContent).toBe("Unable to save this category. Please try again.");
    expect(picker("Example refund").textContent).toBe("Choose a category");
    expect(container.textContent).toContain("1 of 2 open rows categorized");
    expect(picker("Example refund").disabled).toBe(false);
    await click(button("Food › Groceries"));
    expect(picker("Example refund").textContent).toBe("Food › Groceries");
    expect(container.textContent).toContain("2 of 2 open rows categorized");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("uses refreshed saved rows and reports a thrown save failure without changing them", async () => {
    await act(async () => root.render(<Categorize {...props()} />));
    const refreshed = props(); refreshed.rows[1].envelopeId = "dining";
    await act(async () => root.render(<Categorize {...refreshed} />));
    expect(picker("Example refund").textContent).toBe("Food › Dining");
    expect(container.textContent).toContain("2 of 2 open rows categorized");
    vi.mocked(setRowEnvelope).mockRejectedValueOnce(new Error("Synthetic failure"));
    await click(picker("Example refund")); await click(button("Food › Groceries"));
    expect(picker("Example refund").textContent).toBe("Food › Dining");
    expect(container.querySelector('[role="alert"]')).toBeTruthy();
    expect(container.querySelector('a[href="/cards/example-card/split"]')).toBeTruthy();
  });
});
