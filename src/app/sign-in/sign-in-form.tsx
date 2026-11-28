"use client";
import { useState, type FormEvent } from "react";

export type SignInState = "form" | "sent" | "failed";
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

export function SignInFormView({ state, pending = false, onSubmit }: {
  state: SignInState;
  pending?: boolean;
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm" aria-labelledby="sign-in-heading">
      <h2 id="sign-in-heading" className="mb-7 text-xl font-semibold tracking-tight">Sign in with a magic link</h2>
      <form method="post" onSubmit={onSubmit} className="flex flex-col gap-5">
        <div>
          <label htmlFor="email" className="mb-2 block text-sm font-medium text-slate-700">Email address</label>
          <input id="email" name="email" type="email" autoComplete="email" placeholder="you@example.com" required className="w-full rounded-lg border border-slate-300 px-3 py-3 text-sm outline-none placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100" />
        </div>
        <button type="submit" disabled={pending} className="w-full rounded-lg bg-indigo-600 px-4 py-3 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-60">Email me a sign-in link</button>
      </form>
      {state === "sent" && <p role="status" className="mt-5 rounded-lg bg-indigo-50 p-4 text-sm leading-6 text-indigo-800">If your address is eligible, check your inbox for a sign-in link. It expires in 5 minutes.</p>}
      {state === "failed" && <p role="alert" className="mt-5 rounded-lg bg-red-50 p-4 text-sm leading-6 text-red-700">We could not send a link. Check the address and try again.</p>}
    </section>
  );
}

export function SignInForm() {
  const [state, setState] = useState<SignInState>("form");
  const [pending, setPending] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const email = String(new FormData(event.currentTarget).get("email") ?? "");
    setPending(true);
    setState(await requestMagicLink(email));
    setPending(false);
  }
  return <SignInFormView state={state} pending={pending} onSubmit={submit} />;
}
