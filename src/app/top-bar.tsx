import Link from "next/link";
import { signOut } from "./sign-out";

export function TopBar() {
  return <header className="border-b border-slate-200 bg-white">
    <nav aria-label="Main navigation" className="mx-auto flex max-w-6xl flex-wrap items-center gap-6 px-6 py-5">
      <span className="mr-auto text-lg font-semibold tracking-tight">Envelope Budgeting</span>
      <Link href="/" className="text-sm font-medium text-slate-600 hover:text-indigo-700">Cards</Link>
      <Link href="/settings/categories" className="text-sm font-medium text-slate-600 hover:text-indigo-700">Settings</Link>
      <form action={signOut}><button type="submit" className="text-sm font-medium text-slate-600 hover:text-indigo-700">Sign out</button></form>
    </nav>
  </header>;
}
