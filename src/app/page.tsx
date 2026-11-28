import { redirect } from "next/navigation";
import { getCurrentSession } from "@/server/session";
import { signOut } from "./sign-out";
import { TopBar } from "./top-bar";

export default async function HomePage() {
  const session = await getCurrentSession();
  if (!session) redirect("/sign-in");
  return (
    <><TopBar /><main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-6 px-6 py-16">
      <h1 className="text-3xl font-semibold tracking-tight">Envelope Budgeting</h1>
      <p className="text-slate-600">Signed in as {session.user.email}</p>
      <form action={signOut}>
        <button className="rounded-lg bg-indigo-600 px-5 py-3 font-medium text-white hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600" type="submit">Sign out</button>
      </form>
    </main></>
  );
}
