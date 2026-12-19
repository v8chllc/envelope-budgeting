// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const navigation = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
vi.mock("@/server/run-operations", () => ({ setRowEnvelope: vi.fn(), setRowsEnvelope: vi.fn() }));
import { setRowEnvelope, setRowsEnvelope } from "@/server/run-operations";
import { Categorize } from "./categorize-view";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
const bulkFailureText = "Couldn't save the category for these rows. Nothing was changed.";
const props = (): ComponentProps<typeof Categorize> => ({
  card: { id: "example-card", name: "Example Amex", format: "amex" },
  rows: [
    { id: "row-a", runId: "example-run", position: 1, date: "2026-11-14", description: "Example market", amountCents: 8412, open: true, envelopeId: "root", categorySource: null },
    { id: "row-b", runId: "example-run", position: 2, date: "2026-11-13", description: "Example refund", amountCents: -2545, open: true, envelopeId: null, categorySource: null },
  ],
  categories: [
    { id: "root", path: "Allowance", folderId: null, group: null },
    { id: "dining", path: "Food › Dining", folderId: "food", group: "Food" },
    { id: "groceries", path: "Food › Groceries", folderId: "food", group: "Food" },
    { id: "archive", path: "Food › Archive › Other", folderId: "archive", group: "Food › Archive" },
  ],
});
const fourRows = (): ComponentProps<typeof Categorize> => {
  const data = props();
  data.rows.push(
    { ...data.rows[1], id: "row-c", position: 3, description: "Example debit", envelopeId: null },
    { ...data.rows[1], id: "row-d", position: 4, description: "Example credit", envelopeId: "root" },
  );
  return data;
};
beforeEach(() => {
  navigation.refresh.mockReset();
  vi.mocked(setRowEnvelope).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(setRowsEnvelope).mockReset().mockResolvedValue({ ok: true });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
const button = (text: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === text)!;
const picker = (description: string) => container.querySelector<HTMLButtonElement>(`button[aria-label^="Category for ${description}:"]`)!;
const bulkPicker = () => container.querySelector<HTMLButtonElement>('button[aria-controls="bulk-category-picker"]');
const boxes = () => [...container.querySelectorAll<HTMLInputElement>('table input[type="checkbox"]')];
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
    expect(setRowEnvelope).toHaveBeenCalledWith("example-card", "row-b", "groceries", false);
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

  it("selects open rows, toggles all from a partial selection and clears the bar", async () => {
    await act(async () => root.render(<Categorize {...fourRows()} />));
    const [all, market, refund, debit, credit] = boxes();
    expect(boxes().map((box) => box.getAttribute("aria-label"))).toEqual([
      "Select all rows", "Select Example market", "Select Example refund", "Select Example debit", "Select Example credit",
    ]);
    expect(boxes().every((box) => !box.checked)).toBe(true);
    expect(all.indeterminate).toBe(false);
    expect(bulkPicker()).toBeNull();

    await click(market);
    expect(container.textContent).toContain("1 row selected");
    expect(market.closest("tr")?.classList.contains("bg-indigo-50")).toBe(true);
    expect(all.checked).toBe(false);
    expect(all.indeterminate).toBe(true);
    await click(refund);
    expect(container.textContent).toContain("2 rows selected");

    await click(all);
    expect([all, market, refund, debit, credit].every((box) => box.checked)).toBe(true);
    expect(all.indeterminate).toBe(false);
    expect(container.textContent).toContain("4 rows selected");
    await click(all);
    expect(boxes().every((box) => !box.checked)).toBe(true);
    expect(bulkPicker()).toBeNull();

    await click(debit);
    await click(button("Clear selection"));
    expect(boxes().every((box) => !box.checked)).toBe(true);
    expect(all.indeterminate).toBe(false);
    expect(bulkPicker()).toBeNull();
    expect(setRowsEnvelope).not.toHaveBeenCalled();
    expect(setRowEnvelope).not.toHaveBeenCalled();
  });

  it("saves three selected rows together and updates their categories, count and Split link", async () => {
    let finish!: (value: Awaited<ReturnType<typeof setRowsEnvelope>>) => void;
    vi.mocked(setRowsEnvelope).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await act(async () => root.render(<Categorize {...fourRows()} />));
    for (const box of boxes().slice(1, 4)) await click(box);
    expect(container.textContent).toContain("Set their category");
    expect(bulkPicker()?.textContent).toContain("Choose a category");
    await click(bulkPicker()!);
    expect(container.querySelector('label[for="bulk-category-picker-search"]')?.textContent).toBe("Search categories");
    expect([...container.querySelectorAll("#bulk-category-picker section")].map((el) => el.getAttribute("aria-label"))).toEqual([
      "Top-level categories", "Food", "Food › Archive",
    ]);
    await search("fOoD › gRo");
    expect(button("Food › Dining")).toBeUndefined();
    await click(button("Food › Groceries"));

    expect(setRowsEnvelope).toHaveBeenCalledExactlyOnceWith("example-card", { batches: [{ rowIds: ["row-a", "row-b", "row-c"] }] }, "groceries", false);
    expect(setRowEnvelope).not.toHaveBeenCalled();
    expect(boxes().every((box) => box.disabled)).toBe(true);
    expect(["Example market", "Example refund", "Example debit", "Example credit"].every((description) => picker(description).disabled)).toBe(true);
    expect(bulkPicker()?.disabled).toBe(true);
    expect(button("Clear selection").disabled).toBe(true);
    expect(button("Food › Groceries").disabled).toBe(true);
    expect(button("Continue to split").disabled).toBe(true);
    expect(container.textContent).toContain("2 of 4 open rows categorized");

    await act(async () => finish({ ok: true }));
    expect(["Example market", "Example refund", "Example debit"].map((description) => picker(description).textContent)).toEqual(Array(3).fill("Food › Groceries"));
    expect(picker("Example credit").textContent).toBe("Allowance");
    expect(container.textContent).toContain("4 of 4 open rows categorized");
    expect(boxes().every((box) => !box.checked && !box.disabled)).toBe(true);
    expect(bulkPicker()).toBeNull();
    expect(container.querySelector('a[href="/cards/example-card/split"]')?.textContent).toBe("Continue to split");
  });

  it.each(["not found", "throws"])("keeps the bulk selection and categories when the save %s, then retries", async (failure) => {
    if (failure === "not found") vi.mocked(setRowsEnvelope).mockResolvedValueOnce({ error: { kind: "not_found" } });
    else vi.mocked(setRowsEnvelope).mockRejectedValueOnce(new Error("Synthetic failure"));
    await act(async () => root.render(<Categorize {...fourRows()} />));
    await click(boxes()[1]);
    await click(boxes()[2]);
    await click(bulkPicker()!);
    await click(button("Food › Groceries"));

    expect(boxes().map((box) => box.checked)).toEqual([false, true, true, false, false]);
    expect(picker("Example market").textContent).toBe("Allowance");
    expect(picker("Example refund").textContent).toBe("Choose a category");
    expect(container.textContent).toContain("2 of 4 open rows categorized");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(bulkFailureText);
    expect(navigation.refresh).not.toHaveBeenCalled();

    await click(button("Food › Groceries"));
    expect(vi.mocked(setRowsEnvelope).mock.calls).toEqual([
      ["example-card", { batches: [{ rowIds: ["row-a", "row-b"] }] }, "groceries", false],
      ["example-card", { batches: [{ rowIds: ["row-a", "row-b"] }] }, "groceries", false],
    ]);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(bulkPicker()).toBeNull();
  });

  it("removes the bulk error when the user clears the selection", async () => {
    vi.mocked(setRowsEnvelope).mockResolvedValueOnce({ error: { kind: "not_found" } });
    await act(async () => root.render(<Categorize {...props()} />));
    const [, market] = boxes();
    await click(market);
    await click(bulkPicker()!);
    await click(button("Food › Groceries"));
    expect(container.querySelector('[role="alert"]')).toBeTruthy();
    await click(button("Clear selection"));
    await click(market);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(bulkPicker()?.getAttribute("aria-expanded")).toBe("false");
  });

  it("saves one row while preserving the bulk selection and failure alert through refresh", async () => {
    const data = fourRows();
    data.rows[1].envelopeId = "dining";
    data.rows[2].envelopeId = "dining";
    let finish!: (value: Awaited<ReturnType<typeof setRowEnvelope>>) => void;
    vi.mocked(setRowEnvelope).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await act(async () => root.render(<Categorize {...data} />));
    await click(boxes()[1]);
    await click(boxes()[3]);
    vi.mocked(setRowsEnvelope).mockResolvedValueOnce({ error: { kind: "not_found" } });
    await click(bulkPicker()!);
    await click(button("Food › Groceries"));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(bulkFailureText);
    expect(container.querySelector('a[href="/cards/example-card/split"]')).toBeTruthy();
    await click(picker("Example refund"));
    await click(button("Food › Groceries"));
    expect(setRowEnvelope).toHaveBeenCalledExactlyOnceWith("example-card", "row-b", "groceries", false);
    expect(setRowsEnvelope).toHaveBeenCalledExactlyOnceWith("example-card", { batches: [{ rowIds: ["row-a", "row-c"] }] }, "groceries", false);
    expect(bulkPicker()?.disabled).toBe(true);
    expect(button("Continue to split").disabled).toBe(true);
    await act(async () => finish({ ok: true }));
    expect(picker("Example refund").textContent).toBe("Food › Groceries");

    const refreshed = { ...data, rows: data.rows.map((row) => row.id === "row-b" ? { ...row, envelopeId: "groceries" } : row) };
    await act(async () => root.render(<Categorize {...refreshed} />));
    expect(boxes().map((box) => box.checked)).toEqual([false, true, false, true, false]);
    expect(boxes()[0].indeterminate).toBe(true);
    expect(container.textContent).toContain("2 rows selected");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(bulkFailureText);
    expect(bulkPicker()?.disabled).toBe(false);
    expect(container.querySelector('a[href="/cards/example-card/split"]')).toBeTruthy();
  });
});

it("opens each Remember checkbox off and clears import source labels on successful manual saves", async () => {
  const data = props();
  data.rows[0].categorySource = "note";
  data.rows[1].categorySource = "mapping";
  data.rows[1].envelopeId = "groceries";
  await act(async () => root.render(<Categorize {...data} />));
  expect(container.textContent).toContain("From note");
  expect(container.textContent).toContain("From mapping");
  const remember = () => container.querySelector<HTMLInputElement>('label input[type="checkbox"]')!;
  await click(picker("Example market"));
  expect(remember().checked).toBe(false);
  expect(remember().parentElement?.textContent).toBe("Remember for this payee");
  await click(remember());
  await click(picker("Example market"));
  await click(picker("Example market"));
  expect(remember().checked).toBe(false);
  await click(remember());
  await click(container.querySelector<HTMLElement>('section[aria-label="Top-level categories"] button')!);
  expect(setRowEnvelope).toHaveBeenCalledWith("example-card", "row-a", "root", true);
  expect(container.textContent).not.toContain("From note");
  expect(container.textContent).toContain("From mapping");
  await click(boxes()[2]);
  await click(bulkPicker()!);
  expect(remember().checked).toBe(false);
  expect(remember().parentElement?.textContent).toBe("Remember for these payees");
  await click(remember());
  await click(bulkPicker()!);
  await click(bulkPicker()!);
  expect(remember().checked).toBe(false);
  await click(remember());
  await click([...container.querySelectorAll<HTMLElement>("section button")].find((item) => item.textContent === "Food › Groceries")!);
  expect(setRowsEnvelope).toHaveBeenCalledWith("example-card", { batches: [{ rowIds: ["row-b"] }] }, "groceries", true);
  expect(container.textContent).not.toContain("From mapping");
});
