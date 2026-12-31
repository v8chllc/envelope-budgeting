import Link from "next/link";
import { money } from "@/lib/run-format";
import type { AccountsViewData } from "@/server/ledger-operations-db";
import { badgeStyle, primaryButton, secondaryButton } from "../transactions/styles";

const kinds = { checking: "Checking", savings: "Savings", cash: "Cash" };
const columns = "xl:grid-cols-[minmax(0,260fr)_minmax(0,140fr)_minmax(0,150fr)_minmax(0,150fr)_minmax(0,150fr)_minmax(0,292fr)]";
const rowStyle = "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-y-2 gap-x-2 border-b border-gray-200 p-4 xl:gap-0 xl:px-5 xl:py-3 " + columns;

function AccountRow({ account }: { account: AccountsViewData["accounts"][number] }) {
  const minimum = account.minimumBalanceCents;
  const shortfall = minimum === null ? BigInt(0) : BigInt(minimum) - BigInt(account.balanceCents);
  const below = shortfall > BigInt(0);
  return <div role="row" className={rowStyle}>
    <div role="cell" className="col-span-2 min-w-0 wrap-anywhere xl:col-span-1 xl:pr-2">
      <Link className="font-medium text-indigo-700 hover:underline" href={`/transactions?account=${encodeURIComponent(account.id)}`}>{account.name}</Link>
    </div>
    <div role="cell" className="row-start-2 text-gray-600 xl:row-start-auto">{kinds[account.kind]}</div>
    <div role="cell" className="row-start-2 min-w-0 wrap-anywhere xl:row-start-auto xl:pr-2">
      {account.tag ? <span className={badgeStyle + " whitespace-normal wrap-anywhere" + (account.tag.primary ? " border-indigo-100 bg-indigo-50 text-indigo-700" : " border-gray-200 bg-gray-50 text-gray-600")}>{account.tag.name}</span>
        : <span className="text-gray-500">Untagged</span>}
    </div>
    <div role="cell" className={`col-start-3 row-start-1 text-right font-semibold tabular-nums xl:col-start-auto xl:row-start-auto xl:text-left xl:font-medium ${below ? "text-amber-800" : "text-gray-900"}`}>{money(account.balanceCents)}</div>
    <div role="cell" className="col-start-3 row-start-2 text-right text-xs text-gray-500 tabular-nums xl:col-start-auto xl:row-start-auto xl:text-left xl:text-sm xl:text-gray-600">
      <span className="xl:hidden">Cleared </span>{money(account.clearedBalanceCents)}
    </div>
    <div role="cell" className={`col-span-3 flex flex-wrap items-center gap-2 text-xs text-gray-500 xl:col-span-1 xl:text-sm xl:text-gray-600 ${minimum === null ? "hidden xl:flex" : ""}`}>
      {minimum === null ? "—" : <span className="tabular-nums"><span className="xl:hidden">Minimum </span>{money(minimum)}</span>}
      {below && <span className={badgeStyle + " border-amber-200 bg-amber-50 text-amber-800"}>{money(shortfall)} below minimum</span>}
    </div>
  </div>;
}

export function AccountsView({ data }: { data: AccountsViewData }) {
  return <main className="space-y-4 px-6 py-8 xl:px-12">
    <div className="flex flex-col items-start gap-4 md:flex-row md:items-end md:justify-between">
      <div className="space-y-1">
        <h1 className="text-3xl font-bold text-gray-900">Accounts</h1>
        <p className="text-sm text-gray-500">What each account holds, from the transactions recorded here. Select an account to see its transactions.</p>
      </div>
      {data.accounts.length > 0 && <Link className={secondaryButton + " shrink-0"} href="/settings/accounts">Manage accounts</Link>}
    </div>
    {data.accounts.length === 0 ? <section className="flex flex-col items-center gap-2 rounded-lg border border-gray-200 bg-white px-6 py-12 text-center">
      <h2 className="text-xl font-semibold text-gray-900">No accounts yet</h2>
      <p className="text-sm text-gray-500">Add your bank accounts and cash in Settings to see their balances here.</p>
      <Link className={primaryButton + " mt-2"} href="/settings/accounts">Add accounts</Link>
    </section> : <div role="table" aria-label="Account balances" className="overflow-hidden rounded-lg border border-gray-200 bg-white text-sm">
      <div role="row" className={`sr-only border-b border-gray-200 bg-gray-50 text-xs font-medium text-gray-500 xl:not-sr-only xl:grid xl:px-5 xl:py-2.5 ${columns}`}>
        {["Account", "Type", "Tag", "Balance", "Cleared", "Minimum"].map(label => <div role="columnheader" key={label}>{label}</div>)}
      </div>
      {data.accounts.map(account => <AccountRow key={account.id} account={account} />)}
      <div role="row" className={`grid grid-cols-[1fr_auto] items-center bg-gray-50 p-4 font-semibold xl:px-5 xl:py-3 ${columns}`}>
        <div role="cell" className="xl:col-span-3">Total</div>
        <div role="cell" className="text-right tabular-nums xl:text-left">{money(data.totalCents)}</div>
      </div>
    </div>}
  </main>;
}
