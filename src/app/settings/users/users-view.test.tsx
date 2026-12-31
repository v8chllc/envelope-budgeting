// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ManagedUser } from "@/server/user-management-db";

const operations = vi.hoisted(() => ({
  getManagedUsers: vi.fn(), inviteUser: vi.fn(), resendInvitation: vi.fn(),
  cancelInvitation: vi.fn(), disableUser: vi.fn(), enableUser: vi.fn(),
}));
vi.mock("@/server/user-management", () => operations);
import { UsersView } from "./users-view";

it("reports duplicates and retained delivery failures and lets the owner send again", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const owner: ManagedUser = { email: "owner@example.invalid", status: "Owner", joinedAt: new Date(), lastSignInAt: null };
  const invitation: ManagedUser = { email: "invited@example.invalid", status: "Invited", joinedAt: null, lastSignInAt: null };
  const button = (text: string) => [...container.querySelectorAll("button")].find(node => node.textContent === text)!;
  const click = async (text: string) => { await act(async () => button(text).click()); };
  const submit = async (email: string) => {
    container.querySelector("input")!.value = email;
    await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  };
  try {
    operations.getManagedUsers.mockResolvedValueOnce([owner]).mockResolvedValue([owner, invitation]);
    operations.inviteUser.mockResolvedValueOnce({ ok: false, error: "already-listed" }).mockResolvedValueOnce({ ok: false, error: "delivery-failed" });
    operations.resendInvitation.mockResolvedValue({ ok: true });
    await act(async () => root.render(<UsersView initialUsers={[owner]} />));
    expect(container.textContent).toContain("Not recorded");
    await click("Invite someone");
    expect(container.textContent).toContain("They can sign in the first time with Google or an email link using that address.");
    await submit("OWNER@example.invalid");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("already listed");
    expect(container.querySelector("form")).not.toBeNull();
    await submit(invitation.email);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("email could not be sent");
    expect(container.textContent).toContain(invitation.email);
    expect(container.querySelector("form")).toBeNull();
    await click("Send again");
    expect(operations.resendInvitation).toHaveBeenCalledWith(invitation.email);
    expect(container.querySelector('[role="status"]')?.textContent).toContain("sent again");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
