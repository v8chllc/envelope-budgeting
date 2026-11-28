import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/session";
import { SignInForm } from "./sign-in-form";

export default async function SignInPage() {
  if (await getCurrentSession()) redirect("/");
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-5 py-16">
      <div className="mb-8 flex items-center gap-3">
        <span aria-hidden="true" className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white">
          <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>
        </span>
        <h1 className="text-xl font-semibold tracking-tight">Envelope Budgeting</h1>
      </div>
      <SignInForm />
      <p className="mt-6 max-w-md text-center text-sm text-slate-500">Single-user app. Only the allowed address receives a link.</p>
    </main>
  );
}
