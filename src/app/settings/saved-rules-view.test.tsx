// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SavedRules } from "./saved-rules-view";
import { addNote, deleteNote, editMapping, editNote } from "@/server/category-rules";

const navigation = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
vi.mock("@/server/category-rules", () => ({ addNote: vi.fn(), deleteNote: vi.fn(), editNote: vi.fn(), editMapping: vi.fn(), deleteMapping: vi.fn() }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
const categories = [{ id: "groceries", path: "Food › Groceries" }, { id: "dining", path: "Food › Dining" }];
const mapping = { id: "mapping", text: "Example", envelopeId: "groceries" };
const note = { id: "note", text: "Example", envelopeId: "groceries", amountCents: -1000, date: "2026-11-13" };
const button = (label: string) => [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
async function click(label: string) { await act(async () => button(label).click()); }
function fill(name: string, value: string) { container.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[name="${name}"]`)!.value = value; }
async function submit() { await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); }

beforeEach(() => {
  navigation.refresh.mockReset();
  vi.mocked(editMapping).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(addNote).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(editNote).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(deleteNote).mockReset().mockResolvedValue({ ok: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

it("keeps the mapping edit form and entered values after a refusal, then closes it on a successful retry", async () => {
  vi.mocked(editMapping).mockResolvedValueOnce({ error: "Another mapping already uses this match text. Nothing was saved." });
  await act(async () => root.render(<SavedRules kind="mappings" rows={[mapping]} categories={categories} />));
  await click("Edit");
  fill("text", "Changed");
  fill("envelopeId", "dining");
  await submit();
  expect(editMapping).toHaveBeenCalledWith("mapping", { text: "Changed", envelopeId: "dining" });
  expect(container.querySelector("form [role=alert]")?.textContent).toContain("Nothing was saved.");
  expect(container.querySelector<HTMLTextAreaElement>('[name="text"]')?.value).toBe("Changed");
  expect(container.querySelector<HTMLSelectElement>('[name="envelopeId"]')?.value).toBe("dining");
  expect(navigation.refresh).not.toHaveBeenCalled();
  await submit();
  expect(container.querySelector("form")).toBeNull();
  expect(navigation.refresh).toHaveBeenCalledTimes(1);
});

it("adds a note and supports editing, cancelling and deleting existing notes", async () => {
  await act(async () => root.render(<SavedRules kind="notes" rows={[note]} categories={categories} />));
  await click("Add note");
  fill("text", "New payee");
  fill("amount", "12.50");
  fill("date", "2026-11-14");
  fill("envelopeId", "dining");
  await submit();
  expect(addNote).toHaveBeenCalledWith({ text: "New payee", amount: "12.50", date: "2026-11-14", envelopeId: "dining" });
  expect(container.querySelector("form")).toBeNull();
  await click("Edit");
  expect(container.querySelector<HTMLInputElement>('[name="amount"]')?.value).toBe("-10.00");
  await click("Cancel");
  expect(editNote).not.toHaveBeenCalled();
  await click("Edit");
  fill("amount", "15.00");
  await submit();
  expect(editNote).toHaveBeenCalledWith("note", { text: "Example", amount: "15.00", date: "2026-11-13", envelopeId: "groceries" });
  await click("Edit");
  await click("Delete");
  expect(deleteNote).toHaveBeenCalledWith("note");
  expect(container.querySelector("form")).toBeNull();
});

it.each(["Example\nShop", "Example\r\nShop", "Example\rShop"])("preserves the original mapping text %j when editing only its category", async (text) => {
  await act(async () => root.render(<SavedRules kind="mappings" rows={[{ ...mapping, text }]} categories={categories} />));
  await click("Edit");
  expect(container.querySelector<HTMLTextAreaElement>('textarea[name="text"]')?.value).toBe("Example\nShop");
  fill("envelopeId", "dining");
  await submit();
  expect(editMapping).toHaveBeenCalledWith("mapping", { text, envelopeId: "dining" });
});
