"use client";
import { useRef, useState, type FormEvent } from "react";

export type SignInState = "form" | "sent" | "failed" | "sign-in-error";

export async function requestMagicLink(email: string): Promise<SignInState> {
  try {
    const response = await fetch("/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, callbackURL: "/", errorCallbackURL: "/sign-in" }),
    });
    return response.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}

export async function requestGoogleSignIn(): Promise<string | null> {
  try {
    const response = await fetch("/api/auth/sign-in/social", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "google", callbackURL: "/", errorCallbackURL: "/sign-in" }),
    });
    if (!response.ok) return null;
    const { url } = await response.json();
    const authorization = new URL(url);
    return authorization.origin === "https://accounts.google.com" ? authorization.href : null;
  } catch {
    return null;
  }
}

function GoogleIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" className="absolute left-3.5 h-4 w-4">
      <path fill="#4285F4" d="M43.6 24.5c0-1.3-.1-2.6-.4-3.9H24v7.4h11a9.4 9.4 0 0 1-4.1 6.2v4.9h6.6c3.8-3.5 6.1-8.6 6.1-14.6Z" />
      <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.6-4.9c-1.8 1.2-4.1 1.9-6.9 1.9-5.3 0-9.8-3.6-11.4-8.4H5.8v5.1A20 20 0 0 0 24 44Z" />
      <path fill="#FBBC05" d="M12.6 27.7a12 12 0 0 1 0-7.4v-5.1H5.8a20 20 0 0 0 0 17.6l6.8-5.1Z" />
      <path fill="#EA4335" d="M24 11.9c3 0 5.6 1 7.7 3l5.8-5.7A20 20 0 0 0 5.8 15.2l6.8 5.1c1.6-4.8 6.1-8.4 11.4-8.4Z" />
    </svg>
  );
}

export function SignInFormView({ state, pending = false, googleEnabled = false, onSubmit, onGoogleSignIn }: {
  state: SignInState;
  pending?: boolean;
  googleEnabled?: boolean;
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
  onGoogleSignIn?: () => void;
}) {
  return (
    <section className="w-full max-w-[400px] rounded-lg border border-slate-200 bg-white p-6 shadow-sm sm:p-8" aria-labelledby="sign-in-heading">
      <h2 id="sign-in-heading" className="mb-4 text-xl font-semibold tracking-tight">Sign in</h2>
      {state === "sign-in-error" && <p role="alert" className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm leading-5 text-red-700">We could not sign you in. Try again, or use a sign-in link.</p>}
      {googleEnabled && (
        <>
          <button type="button" disabled={pending} onClick={onGoogleSignIn} className="relative flex w-full items-center justify-center rounded-md border border-slate-300 bg-white px-9 py-2 text-sm font-semibold hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-60">
            <GoogleIcon />
            Continue with Google
          </button>
          <div className="my-4 flex items-center gap-3 text-xs text-slate-500"><span className="h-px flex-1 bg-slate-200" />or<span className="h-px flex-1 bg-slate-200" /></div>
        </>
      )}
      <form method="post" onSubmit={onSubmit} className="flex flex-col gap-3.5">
        <div>
          <label htmlFor="email" className="mb-2 block text-sm font-medium">Email address</label>
          <input id="email" name="email" type="email" autoComplete="email" placeholder="you@example.com" required className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none placeholder:text-slate-500 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100" />
        </div>
        <button type="submit" disabled={pending} className="w-full rounded-md bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-60">Email me a sign-in link</button>
      </form>
      {state === "sent" && <p role="status" className="mt-4 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm leading-5 text-slate-600">If your address is eligible, check your inbox for a sign-in link. It expires in 5 minutes.</p>}
      {state === "failed" && <p role="alert" className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm leading-5 text-red-700">We could not send a link. Check the address and try again.</p>}
    </section>
  );
}

export function SignInForm({ googleEnabled, signInError }: { googleEnabled: boolean; signInError: boolean }) {
  const [state, setState] = useState<SignInState>(signInError ? "sign-in-error" : "form");
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);

  function start() {
    if (inFlight.current) return false;
    inFlight.current = true;
    setPending(true);
    return true;
  }
  function finish() {
    inFlight.current = false;
    setPending(false);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!start()) return;
    const email = String(new FormData(event.currentTarget).get("email") ?? "");
    setState(await requestMagicLink(email));
    finish();
  }
  async function signInWithGoogle() {
    if (!start()) return;
    const url = await requestGoogleSignIn();
    if (url) {
      window.location.assign(url);
      return;
    }
    setState("sign-in-error");
    finish();
  }
  return <SignInFormView state={state} pending={pending} googleEnabled={googleEnabled} onSubmit={submit} onGoogleSignIn={signInWithGoogle} />;
}
