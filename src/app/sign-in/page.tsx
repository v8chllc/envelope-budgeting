import { googleSignInAvailable } from "@/server/config";
import { getServerConfig } from "@/server/env";
import { getPageAccess } from "@/server/page-access";
import { SignInForm } from "./sign-in-form";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function SignInPage({ searchParams }: { searchParams: SearchParams }) {
  await getPageAccess("sign-in");
  const googleEnabled = googleSignInAvailable(getServerConfig());
  const query = await searchParams;
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-5 py-16">
      <div className="mb-8 flex items-center gap-3">
        <span aria-hidden="true" className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white">
          <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.7"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>
        </span>
        <h1 className="text-xl font-semibold tracking-tight">Envelope Budgeting</h1>
      </div>
      <SignInForm googleEnabled={googleEnabled} signInError={query.error !== undefined} />
      <p className="mt-6 max-w-md text-center text-sm text-slate-500">Envelope Budgeting is by invitation. Only addresses with access receive a link.</p>
    </main>
  );
}
