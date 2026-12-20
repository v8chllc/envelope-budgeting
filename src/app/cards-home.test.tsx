// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./cards-actions", () => ({ submitReset: vi.fn() }));
import { submitReset } from "./cards-actions";
import { CardsHome } from "./cards-home";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
const cards = (): ComponentProps<typeof CardsHome>["cards"] => [
  { id: "example-card", name: "Example Amex", format: "amex", run: {
    id: "example-run", cardId: "example-card", uploadedAt: new Date("2026-11-15T02:00:00Z"),
    balanceCents: 1000, doneAt: null, openTotalCents: 0, differenceCents: 1000, step: "Reconcile",
  } },
  { id: "other-card", name: "Example Chase", format: "chase", run: null },
];
beforeEach(() => {
  vi.mocked(submitReset).mockReset().mockResolvedValue({ ok: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
const row = () => container.querySelector("tbody tr")!;
const button = (text: string) => [...row().querySelectorAll("button")].find((item) => item.textContent === text)!;
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function render(snapshot = cards()) { await act(async () => root.render(<CardsHome cards={snapshot} />)); }

describe("mounted Cards reset interactions", () => {
  it("identifies the selected card and discards nothing when cancelled", async () => {
    await render();
    expect(container.querySelectorAll("tbody tr")[1].querySelector("button")).toBeNull();
    await click(button("Reset"));
    expect(row().textContent).toContain("Reset Example Amex?");
    expect(row().textContent).toContain("discard the uploaded transactions and all progress for this card");
    expect(submitReset).not.toHaveBeenCalled();
    await click(button("Cancel"));
    expect(button("Confirm reset")).toBeUndefined();
    expect(submitReset).not.toHaveBeenCalled();
    expect(row().textContent).toContain("$10.00");
    expect(row().textContent).toContain("Reconcile");
  });

  it("submits the confirmed identity once while pending, then renders the refreshed server snapshot", async () => {
    let finish!: (value: Awaited<ReturnType<typeof submitReset>>) => void;
    vi.mocked(submitReset).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await render();
    await click(button("Reset"));
    await click(button("Confirm reset"));
    expect(button("Resetting…").disabled).toBe(true);
    expect(button("Cancel").disabled).toBe(true);
    expect(button("Reset").disabled).toBe(true);
    await click(button("Resetting…"));
    expect(submitReset).toHaveBeenCalledExactlyOnceWith("example-card", "example-run");
    expect(row().textContent).toContain("Reconcile");
    // The successful action revalidates Cards on the server, delivering new props.
    const refreshed = cards();
    refreshed[0].run = null;
    await act(async () => {
      finish({ ok: true });
      root.render(<CardsHome cards={refreshed} />);
    });
    expect(row().textContent).toBe("Example Amex————UploadUpload export");
    expect(button("Reset")).toBeUndefined();
  });

  it("retains the identity originally confirmed when a newer upload arrives", async () => {
    vi.mocked(submitReset).mockResolvedValueOnce({ error: { kind: "conflict" } });
    const refreshed = cards();
    await render();
    await click(button("Reset"));
    refreshed[0].run = { ...refreshed[0].run!, id: "replacement-run", balanceCents: 2000, differenceCents: 2000 };
    await render(refreshed);
    await click(button("Confirm reset"));
    expect(submitReset).toHaveBeenCalledExactlyOnceWith("example-card", "example-run");
    expect(row().querySelector('[role="alert"]')!.textContent).toContain("This upload has changed.");
    expect(row().textContent).toContain("$20.00");
    await click(button("Cancel"));
    await click(button("Reset"));
    await click(button("Confirm reset"));
    expect(submitReset).toHaveBeenLastCalledWith("example-card", "replacement-run");
  });

  it("reports a failed reset and preserves the displayed run and its figures", async () => {
    vi.mocked(submitReset).mockRejectedValueOnce(new Error("Synthetic failure"));
    await render();
    const before = [...row().querySelectorAll("td")].slice(0, 5).map((cell) => cell.textContent);
    await click(button("Reset"));
    await click(button("Confirm reset"));
    expect(row().querySelector('[role="alert"]')!.textContent).toBe("Unable to reset this upload. Please try again.");
    expect([...row().querySelectorAll("td")].slice(0, 5).map((cell) => cell.textContent)).toEqual(before);
    expect(button("Confirm reset").disabled).toBe(false);
    expect(row().querySelector('a[href="/cards/example-card/reconcile"]')).toBeTruthy();
  });
});
