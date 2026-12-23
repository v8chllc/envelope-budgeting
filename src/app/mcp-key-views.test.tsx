// @vitest-environment jsdom
import { randomBytes } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createKey, replaceKey } from "./mcp-key-actions";
import { Onboarding } from "./onboarding/onboarding-view";
import { ClaudeSettings } from "./settings/claude/claude-settings";

const navigation = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
vi.mock("./mcp-key-actions", () => ({ createKey: vi.fn(), replaceKey: vi.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
const dates = { createdAt: new Date("2026-12-21T15:02:00Z"), lastUsedAt: null };
let credential: NonNullable<Awaited<ReturnType<typeof createKey>>>;
let copied = "";

Object.assign(HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) { this.open = true; },
  close(this: HTMLDialogElement) { this.open = false; },
});

beforeEach(() => {
  vi.resetAllMocks();
  credential = { ...dates, key: randomBytes(32).toString("hex"), origin: "http://localhost:3000" };
  vi.mocked(createKey).mockResolvedValue(credential);
  vi.mocked(replaceKey).mockResolvedValue(credential);
  copied = "";
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    writeText: async (value: string) => { copied = value; },
  } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  copied = "";
});

const button = (label: string, area: ParentNode = container) => [...area.querySelectorAll("button")].find((item) => item.textContent === label)!;
async function click(element: HTMLElement) { await act(async () => element.click()); }
const containsKey = () => container.textContent?.includes(credential.key) ?? false;

it("reveals the newly created key and connection command, copies both, then discards the key", async () => {
  await act(async () => root.render(<Onboarding />));
  expect(containsKey()).toBe(false);
  await click(button("Create key"));
  expect(containsKey()).toBe(true);
  expect(container.querySelector("h1")?.textContent).toBe("Copy your key now");
  await click(button("Copy key"));
  expect(copied === credential.key).toBe(true);
  await click(button("Copy configuration"));
  expect(copied.includes("http://localhost:3000/api/mcp") && copied.includes(`Authorization: Bearer ${credential.key}`)).toBe(true);
  await click(button("I’ve saved my key"));
  expect(containsKey()).toBe(false);
  expect(container.querySelector("h1")?.textContent).toBe("Your key is ready");
  expect(button("Go to Budget")).toBeTruthy();
});

it("confirms replacements, displays the new key once, and clears it when done", async () => {
  await act(async () => root.render(<ClaudeSettings initialDates={{ ...dates, lastUsedAt: new Date("2026-12-21T16:00:00Z") }} />));
  expect(containsKey()).toBe(false);
  await click(button("Replace key"));
  const dialog = container.querySelector("dialog[open]")!;
  expect(dialog.querySelector("h2")?.textContent).toBe("Replace your MCP key?");
  await click(button("Cancel", dialog));
  expect(replaceKey).not.toHaveBeenCalled();
  await click(button("Replace key"));
  await click(button("Replace key", dialog));
  expect(containsKey()).toBe(true);
  expect(container.querySelector("h2")?.textContent).toBe("Copy your new key now");
  // The real replacement action revalidates the server page and supplies fresh dates.
  await act(async () => root.render(<ClaudeSettings initialDates={dates} />));
  await click(button("Done"));
  expect(containsKey()).toBe(false);
  expect(container.textContent?.includes("Not used yet")).toBe(true);
});

it("discards a revealed key restored from the browser back-forward cache", async () => {
  await act(async () => root.render(<Onboarding />));
  await click(button("Create key"));
  await act(async () => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  expect(containsKey()).toBe(false);
  expect(navigation.refresh).toHaveBeenCalledOnce();
});

it("discards a replacement and refreshes metadata when the settings document is restored", async () => {
  await act(async () => root.render(<ClaudeSettings initialDates={dates} />));
  await click(button("Replace key"));
  await click(button("Replace key", container.querySelector("dialog[open]")!));
  expect(containsKey()).toBe(true);
  await act(async () => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  expect(containsKey()).toBe(false);
  expect(navigation.refresh).toHaveBeenCalledOnce();
});
