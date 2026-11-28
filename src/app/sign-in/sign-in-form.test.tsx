import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requestMagicLink, SignInFormView } from "./sign-in-form";
const sent = "If your address is eligible, check your inbox for a sign-in link. It expires in 5 minutes.";
const failed = "We could not send a link. Check the address and try again.";
afterEach(() => { vi.unstubAllGlobals(); });
describe("three sign-in form states", () => {
  it.each(["form", "sent", "failed"] as const)("renders the exact copy in %s", (state) => {
    const html = renderToStaticMarkup(<SignInFormView state={state} />);
    for (const copy of ["Sign in with a magic link", "Email address", "you@example.com", "Email me a sign-in link"]) expect(html).toContain(copy);
    expect(html.includes(sent)).toBe(state === "sent");
    expect(html.includes(failed)).toBe(state === "failed");
    if (state === "sent") expect(html).toContain('role="status"');
    if (state === "failed") expect(html).toContain('role="alert"');
  });
  it("uses POST for native submission before hydration", () => {
    expect(renderToStaticMarkup(<SignInFormView state="form" />)).toMatch(/<form\b[^>]*\bmethod="post"/);
  });
  it("reports accepted requests without exposing whether the address is allowed", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('{"status":true}', { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    expect(await requestMagicLink("owner@example.invalid")).toBe("sent");
    expect(await requestMagicLink("other@example.invalid")).toBe("sent");
    expect(fetch).toHaveBeenCalledWith("/api/auth/sign-in/magic-link", expect.objectContaining({ method: "POST", body: JSON.stringify({ email: "owner@example.invalid", callbackURL: "/", errorCallbackURL: "/sign-in" }) }));
  });
  it("reports HTTP and network failures using the send-failed state", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response("failed", { status: 500 })).mockResolvedValueOnce(new Response("rate limited", { status: 429 })).mockRejectedValueOnce(new Error("network unavailable"));
    vi.stubGlobal("fetch", fetch);
    for (let i = 0; i < 3; i++) expect(await requestMagicLink("owner@example.invalid")).toBe("failed");
  });
});
