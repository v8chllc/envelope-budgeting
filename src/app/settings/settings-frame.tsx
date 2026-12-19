import Link from "next/link";
import type { ReactNode } from "react";
import { TopBar } from "../top-bar";

export function SettingsFrame({ tab, children }: { tab: "categories" | "cards" | "mappings" | "notes"; children: ReactNode }) {
  return <><TopBar /><main className="mx-auto max-w-6xl px-6 py-10">
    <h1 className="text-3xl font-semibold tracking-tight">Settings</h1>
    <nav aria-label="Settings" className="mb-8 mt-6 flex gap-6 border-b border-slate-200">
      {([['categories', 'Categories'], ['cards', 'Cards'], ['mappings', 'Mappings'], ['notes', 'Notes']] as const).map(([value, label]) => <Link key={value} href={`/settings/${value}`} aria-current={tab === value ? "page" : undefined} className={`border-b-2 px-1 pb-3 text-sm font-medium ${tab === value ? "border-indigo-600 text-indigo-700" : "border-transparent text-slate-500 hover:text-slate-800"}`}>{label}</Link>)}
    </nav>
    {children}
  </main></>;
}
