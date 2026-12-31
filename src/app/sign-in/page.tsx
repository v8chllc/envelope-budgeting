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
    <main className="flex min-h-screen flex-col items-center justify-center px-4 py-16">
      <h1 className="mb-7 text-xl font-semibold tracking-tight">Envelope Budgeting</h1>
      <SignInForm googleEnabled={googleEnabled} signInError={query.error !== undefined} />
      <p className="mt-6 max-w-md text-center text-xs leading-5 text-slate-500">Single-user app. Only the allowed address can sign in.</p>
    </main>
  );
}
