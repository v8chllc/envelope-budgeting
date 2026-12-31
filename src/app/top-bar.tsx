import Link from "next/link";
import { signOut } from "./sign-out";

export function TopBar({ budget = false, accounts = false, cards = false, transactions = false, onboarding = false, claude = false }: {
  budget?: boolean; accounts?: boolean; cards?: boolean; transactions?: boolean; onboarding?: boolean; claude?: boolean;
}) {
  if (onboarding) return <header className="flex items-center justify-between border-b border-gray-200 bg-white px-8 py-4 text-sm">
    <span className="font-semibold text-gray-900">Envelope Budgeting</span>
    <form action={signOut}><button type="submit" className="text-gray-500 hover:text-indigo-700">Sign out</button></form>
  </header>;
  const compact = budget || accounts || transactions || claude;
  return <header className={compact ? "border-b border-gray-200 bg-white" : "border-b border-slate-200 bg-white"}>
    <nav aria-label="Main navigation" className={compact ? "flex flex-wrap items-center gap-8 px-8 py-4" : "mx-auto flex max-w-6xl flex-wrap items-center gap-6 px-6 py-5"}>
      <span className={compact ? "mr-auto text-sm font-semibold text-gray-900" : "mr-auto text-lg font-semibold tracking-tight"}>Envelope Budgeting</span>
      <Link href="/" aria-current={budget ? "page" : undefined} className={budget ? "text-sm font-semibold text-gray-900" : compact ? "text-sm text-gray-500 hover:text-indigo-700" : "text-sm font-medium text-slate-600 hover:text-indigo-700"}>Budget</Link>
      <Link href="/accounts" aria-current={accounts ? "page" : undefined} className={accounts ? "text-sm font-semibold text-gray-900" : compact ? "text-sm text-gray-500 hover:text-indigo-700" : "text-sm font-medium text-slate-600 hover:text-indigo-700"}>Accounts</Link>
      <Link href="/transactions" aria-current={transactions ? "page" : undefined} className={`text-sm font-medium ${transactions ? "font-semibold text-gray-900" : "text-slate-600 hover:text-indigo-700"}`}>Transactions</Link>
      <Link href="/cards" aria-current={cards ? "page" : undefined} className={cards ? "text-sm font-semibold text-gray-900" : compact ? "text-sm text-gray-500 hover:text-indigo-700" : "text-sm font-medium text-slate-600 hover:text-indigo-700"}>Cards</Link>
      <Link href="/settings/categories" className={claude ? "text-sm font-semibold text-gray-900" : compact ? "text-sm text-gray-500 hover:text-indigo-700" : "text-sm font-medium text-slate-600 hover:text-indigo-700"}>Settings</Link>
      <form action={signOut}><button type="submit" className={compact ? "text-sm text-gray-500 hover:text-indigo-700" : "text-sm font-medium text-slate-600 hover:text-indigo-700"}>Sign out</button></form>
    </nav>
  </header>;
}
