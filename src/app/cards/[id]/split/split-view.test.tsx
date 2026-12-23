// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const navigation = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
vi.mock("./actions", () => ({ submitMarkEntered: vi.fn() }));
import { submitMarkEntered } from "./actions";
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
  ], totalCents: 5867,
});
beforeEach(() => {
  navigation.refresh.mockReset(); writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  vi.mocked(submitMarkEntered).mockReset().mockResolvedValue({ kind: "conflict" });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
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
