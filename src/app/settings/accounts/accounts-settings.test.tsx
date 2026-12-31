// @vitest-environment jsdom
import { act, startTransition, Suspense, use, useState, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const operations = vi.hoisted(() => ({ addAccount: vi.fn(), editAccount: vi.fn(), deleteAccount: vi.fn(), refresh: vi.fn() }));
vi.mock("@/server/ledger-operations", () => operations);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: operations.refresh }) }));
import { AccountsSettings } from "./accounts-settings";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Object.assign(HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) { this.open = true; },
  close(this: HTMLDialogElement) { this.open = false; },
});
type Account = ComponentProps<typeof AccountsSettings>["accounts"][number];
const account: Account = { id: "bank", name: "Example Bank", kind: "checking" as const, tagId: "tag", minimumBalanceCents: 400000 };
const tags = [{ id: "tag", name: "biz" }, { id: "tag2", name: "personal" }];
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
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
async function render(accounts: Account[] = [account]) {
  await act(async () => root.render(<AccountsSettings accounts={accounts} tags={tags} />));
}
function field(name: string) {
  return container.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!;
}
function button(name: string, scope: ParentNode = container) {
  return [...scope.querySelectorAll("button")].find(button => button.textContent === name)!;
}
async function click(name: string, scope?: ParentNode) {
  await act(async () => button(name, scope).click());
}
async function save() {
  await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
}

it("adds an account with optional fields, refreshes and renders saved values", async () => {
  operations.addAccount.mockResolvedValue({ ok: true });
  await render([]);
  expect(container.textContent).toContain("No accounts yet");
  await click("Add account");
  field("name").value = "Example Savings";
  field("kind").value = "savings";
  field("tag").value = "tag2";
  field("minimum").value = "1,234.56";
  await save();
  expect(operations.addAccount).toHaveBeenCalledWith({ name: "Example Savings", kind: "savings", tagId: "tag2", minimumBalanceCents: 123456 });
  expect(operations.refresh).toHaveBeenCalledTimes(1);
  expect(container.querySelector("form")).toBeNull();
  await render([{ ...account, name: "Example Savings", kind: "savings", tagId: "tag2", minimumBalanceCents: 123456 }]);
  expect(container.textContent).toContain("Example Savings");
  expect(container.textContent).toContain("personal");
  expect(container.textContent).toContain("$1,234.56");
});

it("edits all fields and clears the minimum explicitly", async () => {
  operations.editAccount.mockResolvedValue({ ok: true });
  await render();
  await click("Edit");
  expect(field("minimum").value).toBe("4,000.00");
  expect(field("kind").value).toBe("checking");
  expect(field("tag").value).toBe("tag");
  field("name").value = "Renamed";
  field("kind").value = "cash";
  field("tag").value = "";
  field("minimum").value = "";
  await save();
  expect(operations.editAccount).toHaveBeenCalledWith("bank", { name: "Renamed", kind: "cash", tagId: null, minimumBalanceCents: null });
  expect(operations.refresh).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<AccountsSettings accounts={[{ ...account, name: "Renamed", kind: "cash", tagId: null, minimumBalanceCents: null }]} tags={tags} />));
  expect(container.textContent).toContain("Renamed");
  expect(container.textContent).not.toContain("$4,000.00");
});

it("keeps the draft on a refused save and refuses an invalid decimal minimum", async () => {
  operations.editAccount.mockResolvedValue({ error: "An account with that name already exists." });
  await render();
  await click("Edit");
  field("name").value = "Duplicate";
  field("kind").value = "savings";
  field("tag").value = "tag2";
  field("minimum").value = "2.345";
  await save();
  expect(operations.editAccount).not.toHaveBeenCalled();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("positive minimum balance in whole cents");
  field("minimum").value = "25.00";
  await save();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("An account with that name already exists.");
  expect([field("name").value, field("kind").value, field("tag").value, field("minimum").value]).toEqual(["Duplicate", "savings", "tag2", "25.00"]);
  expect(container.textContent).toContain("Example Bank");
  expect(operations.refresh).not.toHaveBeenCalled();
});

it("confirms before deleting, keeps refused accounts listed, and refreshes after a successful deletion", async () => {
  operations.deleteAccount.mockResolvedValueOnce({ error: "This account is used by a transaction and can't be deleted." }).mockResolvedValueOnce({ ok: true });
  await render();
  await click("Edit");
  await click("Delete");
  let dialog = container.querySelector("dialog[open]")!;
  expect(dialog.textContent).toContain("Delete Example Bank?");
  expect(operations.deleteAccount).not.toHaveBeenCalled();
  await click("Cancel", dialog);
  expect(operations.deleteAccount).not.toHaveBeenCalled();
  field("name").value = "Unsaved input";
  await click("Delete");
  dialog = container.querySelector("dialog[open]")!;
  await click("Delete account", dialog);
  expect(container.querySelector("dialog[open]")).toBeNull();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("This account is used by a transaction and can't be deleted.");
  expect(container.textContent).toContain("Example Bank");
  expect(field("name").value).toBe("Unsaved input");
  expect(operations.refresh).not.toHaveBeenCalled();
  await click("Delete");
  await click("Delete account", container.querySelector("dialog[open]")!);
  expect(operations.deleteAccount).toHaveBeenLastCalledWith("bank");
  expect(operations.refresh).toHaveBeenCalledTimes(1);
  await render([]);
  expect(container.textContent).not.toContain("Example Bank");
});

it("keeps account actions disabled until a suspended refresh delivers the saved minimum", async () => {
  let deliver!: (accounts: Account[]) => void;
  const response = new Promise<Account[]>((resolve) => { deliver = resolve; });
  function Harness() {
    const [snapshot, setSnapshot] = useState<Account[] | Promise<Account[]>>([account]);
    operations.refresh.mockImplementation(() => startTransition(() => setSnapshot(response)));
    return <AccountsSettings accounts={snapshot instanceof Promise ? use(snapshot) : snapshot} tags={tags} />;
  }

  operations.editAccount.mockResolvedValue({ ok: true });
  await act(async () => root.render(<Suspense fallback={<p>Loading</p>}><Harness /></Suspense>));
  await click("Edit");
  field("minimum").value = "500.00";
  await save();

  expect(container.textContent).toContain("$4,000.00");
  expect(button("Edit").disabled).toBe(true);
  expect(button("Add account").disabled).toBe(true);
  await click("Edit");
  await click("Add account");
  expect(container.querySelector("form")).toBeNull();

  await act(async () => deliver([{ ...account, minimumBalanceCents: 50000 }]));
  expect(container.textContent).toContain("$500.00");
  expect(button("Edit").disabled).toBe(false);
  expect(button("Add account").disabled).toBe(false);
  await click("Edit");
  expect(field("minimum").value).toBe("500.00");
  field("name").value = "Renamed";
  await save();
  expect(operations.editAccount).toHaveBeenLastCalledWith(account.id, expect.objectContaining({ name: "Renamed", minimumBalanceCents: 50000 }));
});
