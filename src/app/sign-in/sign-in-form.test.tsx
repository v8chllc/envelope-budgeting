import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requestGoogleSignIn, requestMagicLink, SignInFormView } from "./sign-in-form";
const sent = "If your address is eligible, check your inbox for a sign-in link. It expires in 5 minutes.";
const failed = "We could not send a link. Check the address and try again.";
afterEach(() => { vi.unstubAllGlobals(); });
describe("email sign-in form states", () => {
  it.each(["form", "sent", "failed"] as const)("renders the exact copy in %s", (state) => {
    const html = renderToStaticMarkup(<SignInFormView state={state} />);
    for (const copy of ["Sign in", "Email address", "you@example.com", "Email me a sign-in link"]) expect(html).toContain(copy);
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

describe("Google sign-in", () => {
  it.each([true, false])("renders only one generic callback error and usable email form (Google enabled: %s)", (googleEnabled) => {
    const markup = renderToStaticMarkup(<SignInFormView state="sign-in-error" googleEnabled={googleEnabled} />);
    expect(markup.match(/role="alert"/g)).toHaveLength(1);
    expect(markup).toContain("We could not sign you in. Try again, or use a sign-in link.");
    expect(markup).toContain("Email me a sign-in link");
    expect(markup).not.toMatch(/<button[^>]*\bdisabled(?:=""|[ >])/);
    expect(markup.includes("Continue with Google")).toBe(googleEnabled);
  });
  it("disables both methods while starting sign-in", () => {
    const markup = renderToStaticMarkup(<SignInFormView state="form" googleEnabled pending />);
    expect(markup.match(/<button[^>]*disabled/g)).toHaveLength(2);
  });
  it("starts Google authorization with fixed local callbacks", async () => {
    const authorization = "https://accounts.google.com/o/oauth2/v2/auth";
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ url: authorization }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    expect(await requestGoogleSignIn()).toBe(authorization);
    expect(fetch).toHaveBeenCalledWith("/api/auth/sign-in/social", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ provider: "google", callbackURL: "/", errorCallbackURL: "/sign-in" }),
    }));
  });
  it("reports refused, invalid, and failed requests generically", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response("refused", { status: 403 }))
      .mockResolvedValueOnce(Response.json({ url: "https://other.example.invalid" }))
      .mockResolvedValueOnce(Response.json({ url: "invalid" }))
      .mockRejectedValueOnce(new Error("network unavailable"));
    vi.stubGlobal("fetch", fetch);
    for (let i = 0; i < 4; i++) expect(await requestGoogleSignIn()).toBeNull();
  });
});
