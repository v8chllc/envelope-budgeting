import Link from "next/link";
import type { ReactNode } from "react";
import { TopBar } from "../top-bar";

export function SettingsFrame({ tab, children }: { tab: "categories" | "cards" | "mappings" | "notes" | "budget" | "claude"; children: ReactNode }) {
  return <><TopBar claude={tab === "claude" || tab === "budget"} /><main className={(tab === "claude" || tab === "budget") ? "px-6 py-8 sm:px-12" : "mx-auto max-w-6xl px-6 py-10"}>
    <h1 className={(tab === "claude" || tab === "budget") ? "text-3xl font-bold text-gray-900" : "text-3xl font-semibold tracking-tight"}>Settings</h1>
    <nav aria-label="Settings" className={(tab === "claude" || tab === "budget") ? "mb-6 mt-6 flex flex-wrap gap-8 border-b border-gray-200" : "mb-8 mt-6 flex flex-wrap gap-6 border-b border-slate-200"}>
      {([['categories', 'Categories'], ['cards', 'Cards'], ['mappings', 'Mappings'], ['notes', 'Notes'], ['budget', 'Budget'], ['claude', 'Claude']] as const).map(([value, label]) => <Link key={value} href={`/settings/${value}`} aria-current={tab === value ? "page" : undefined} className={`border-b-2 px-1 pb-3 text-sm font-medium ${tab === value ? "border-indigo-600 text-indigo-700" : "border-transparent text-slate-500 hover:text-slate-800"}`}>{label}</Link>)}
    </nav>
    {children}
  </main></>;
}
