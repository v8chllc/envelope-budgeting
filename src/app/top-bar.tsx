import Link from "next/link";
import { signOut } from "./sign-out";

export function TopBar({ transactions = false }: { transactions?: boolean }) {
  return <header className={transactions ? "border-b border-gray-200 bg-white" : "border-b border-slate-200 bg-white"}>
    <nav aria-label="Main navigation" className={transactions ? "flex flex-wrap items-center gap-8 px-8 py-4" : "mx-auto flex max-w-6xl flex-wrap items-center gap-6 px-6 py-5"}>
      <span className={transactions ? "mr-auto text-sm font-semibold text-gray-900" : "mr-auto text-lg font-semibold tracking-tight"}>Envelope Budgeting</span>
      <Link href="/transactions" aria-current={transactions ? "page" : undefined} className={`text-sm font-medium ${transactions ? "font-semibold text-gray-900" : "text-slate-600 hover:text-indigo-700"}`}>Transactions</Link>
      <Link href="/" className={transactions ? "text-sm text-gray-500 hover:text-indigo-700" : "text-sm font-medium text-slate-600 hover:text-indigo-700"}>Cards</Link>
      <Link href="/settings/categories" className={transactions ? "text-sm text-gray-500 hover:text-indigo-700" : "text-sm font-medium text-slate-600 hover:text-indigo-700"}>Settings</Link>
      <form action={signOut}><button type="submit" className={transactions ? "text-sm text-gray-500 hover:text-indigo-700" : "text-sm font-medium text-slate-600 hover:text-indigo-700"}>Sign out</button></form>
    </nav>
  </header>;
}
