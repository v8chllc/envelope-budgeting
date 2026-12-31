import Link from "next/link";
import type { ReactNode } from "react";
import { TopBar } from "../top-bar";

const tabs = [
  ["categories", "Categories"], ["accounts", "Accounts"], ["cards", "Cards"], ["mappings", "Mappings"],
  ["notes", "Notes"], ["budget", "Budget"], ["claude", "Claude"], ["users", "Users"],
] as const;

export function SettingsFrame({ tab, owner = false, children }: { tab: typeof tabs[number][0]; owner?: boolean; children: ReactNode }) {
  const compact = tab === "claude" || tab === "budget" || tab === "users" || tab === "accounts";
  return <><TopBar claude={compact} /><main className={compact ? "px-6 py-8 sm:px-12" : "mx-auto max-w-6xl px-6 py-10"}>
    <h1 className={compact ? "text-3xl font-bold text-gray-900" : "text-3xl font-semibold tracking-tight"}>Settings</h1>
    <nav aria-label="Settings" className={compact ? "mb-6 mt-6 flex flex-wrap gap-x-8 gap-y-4 border-b border-gray-200" : "mb-8 mt-6 flex flex-wrap gap-6 border-b border-slate-200"}>
      {tabs.filter(([value]) => value !== "users" || owner).map(([value, label]) => <Link key={value} href={`/settings/${value}`} aria-current={tab === value ? "page" : undefined} className={`border-b-2 px-1 pb-3 text-sm font-medium ${tab === value ? "border-indigo-600 text-indigo-700" : "border-transparent text-slate-500 hover:text-slate-800"}`}>{label}</Link>)}
    </nav>
    {children}
  </main></>;
}
