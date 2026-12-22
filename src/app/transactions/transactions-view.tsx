"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { TransactionEditor } from "./transaction-editor";
import { BatchPanel } from "./batch-panel";
import { useState, useTransition } from "react";
import { money, transactionDate } from "@/lib/run-format";
import type { getAccounts, getBatches, getTags, getTransactions } from "@/server/ledger-operations";
import { secondaryButton } from "../settings/form-styles";

export type Transaction = NonNullable<Awaited<ReturnType<typeof getTransactions>>>[number];
export type TransactionsProps = {
  accounts: Pick<NonNullable<Awaited<ReturnType<typeof getAccounts>>>[number], "id" | "name">[];
  tags: Pick<NonNullable<Awaited<ReturnType<typeof getTags>>>[number], "id" | "name">[];
  transactions: Transaction[];
  batches: NonNullable<Awaited<ReturnType<typeof getBatches>>>;
  categories: { id: string; path: string }[];
};

const filterStyle = "block rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-normal";
const badgeStyle = "inline-block rounded-md border px-2 py-1 text-xs font-medium whitespace-nowrap";

export function TransactionsView({ accounts, tags, transactions, batches, categories }: TransactionsProps) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [editing, setEditing] = useState<string | null>(null);
  const [batchId, setBatchId] = useState<string | null>(null);
  const [account, setAccount] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const accountNames = new Map(accounts.map(({ id, name }) => [id, name]));
  const tagNames = new Map(tags.map(({ id, name }) => [id, name]));
  const categoryPaths = new Map(categories.map(({ id, path }) => [id, path]));
  const batchNumbers = new Map([...batches].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
    .map((batch, index) => [batch.id, index + 1]));
  const selectedBatch = batches.find((batch) => batch.id === batchId);
  const edited = transactions.find((row) => row.id === editing);
  const editedBatch = batches.find((batch) => batch.id === edited?.batchId);
  const visible = transactions.filter((row) =>
    (!selectedBatch || row.batchId === selectedBatch.id) &&
    (!account || row.accountId === account || row.otherAccountId === account) &&
    (!from || row.date >= from) && (!to || row.date <= to))
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));

  return <main className="mx-auto max-w-[90rem] px-6 py-8 lg:px-12">
    <h1 className="text-3xl font-bold tracking-tight">Transactions</h1>
    <p className="mt-1 text-sm text-slate-500">Money in and out of every account. Correct a transaction here; Claude adds them through the MCP server.</p>
    {refreshing && <p role="status" className="mt-2 text-sm text-slate-500">Refreshing transactions…</p>}
    {transactions.length === 0 && !selectedBatch ? <section className="mt-4 rounded-lg border border-slate-200 bg-white px-6 py-12 text-center">
      <h2 className="text-xl font-semibold">No transactions yet</h2>
      <p className="mb-4 mt-2 text-sm text-slate-500">Claude adds bank transactions through the MCP server. Recording a card payment from its split adds one too.</p>
      <Link href="/" className={secondaryButton}>Go to Cards</Link>
    </section> : <>
      {edited ? <TransactionEditor key={edited.id} transaction={edited} accounts={accounts} tags={tags} categories={categories} source={<><SourceBadge row={edited} />{editedBatch && <span className="text-xs text-slate-500">Batch {batchNumbers.get(editedBatch.id)}, imported {new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" }).format(editedBatch.createdAt)}</span>}</>} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); startRefresh(() => router.refresh()); }} /> : <div className="my-4 flex flex-wrap gap-3 text-sm">
        <label className="space-y-2 font-medium">Account
          <select className={filterStyle + " w-[200px]"} value={account} onChange={(event) => setAccount(event.target.value)}>
            <option value="">All accounts</option>
            {accounts.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label className="space-y-2 font-medium">From
          <input type="date" className={filterStyle} value={from} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label className="space-y-2 font-medium">To
          <input type="date" className={filterStyle} value={to} onChange={(event) => setTo(event.target.value)} />
        </label>
        {selectedBatch && <div className="flex items-start gap-2"><span className={badgeStyle + " border-indigo-100 bg-indigo-50 text-indigo-700"}>Batch {batchNumbers.get(selectedBatch.id)}</span><button className="text-indigo-700" onClick={() => setBatchId(null)}>Clear</button></div>}
        <p className="ml-auto text-slate-500" aria-live="polite">{visible.length} {visible.length === 1 ? "transaction" : "transactions"}</p>
      </div>}
      {selectedBatch && !edited && <BatchPanel key={selectedBatch.id} batch={selectedBatch} number={batchNumbers.get(selectedBatch.id)!} transactions={transactions} accounts={accounts} refreshing={refreshing} onDone={() => { setBatchId(null); startRefresh(() => router.refresh()); }} />}
      {visible.length === 0 ? <p className="rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">No transactions match these filters.</p> :
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500"><tr>
              {["Date", "Account", "Payee", "Amount", "Lines", "Tag", "Cleared", "Source"].map((heading) => <th scope="col" key={heading} className="px-3 py-2.5 font-medium">{heading}</th>)}
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr></thead>
            <tbody>{visible.map((row) => <tr key={row.id} className={`border-t border-slate-200 ${editing === row.id ? "bg-indigo-50" : ""}`}>
              <td className="whitespace-nowrap px-3 py-3" title={row.date}>{transactionDate(row.date)}</td>
              <td className="px-3 py-3 text-slate-600">{accountNames.get(row.accountId) ?? "Unknown account"}</td>
              <th scope="row" className="px-3 py-3 font-medium">{row.payee || (row.kind === "transfer" ? "Transfer" : "—")}</th>
              <td className={`whitespace-nowrap px-3 py-3 tabular-nums ${row.amountCents > 0 ? "text-green-700" : ""}`}>{row.amountCents > 0 ? "+" : ""}{money(row.amountCents)}</td>
              <td className="px-3 py-3 text-slate-600">
                {row.kind === "transfer" ? `Transfer ${row.amountCents > 0 ? "from" : "to"} ${accountNames.get(row.otherAccountId!) ?? "Unknown account"}` :
                  row.lines.map((line) => <div key={line.position}>
                    {line.envelopeId ? categoryPaths.get(line.envelopeId) ?? "Unknown category" : row.kind === "adjustment" ? "Adjustment, to Available" : "Available"}
                    {row.lines.length > 1 && <span> {money(line.amountCents)}</span>}
                  </div>)}
              </td>
              <td className="px-3 py-3">{row.tagId ? <span className={badgeStyle + " border-indigo-100 bg-indigo-50 text-indigo-700"}>{tagNames.get(row.tagId) ?? "Unknown tag"}</span> : "—"}</td>
              <td className="px-3 py-3"><span aria-label={row.cleared ? "Cleared" : "Not cleared"} className={`inline-flex size-4 items-center justify-center rounded border text-xs ${row.cleared ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white"}`}>{row.cleared ? "✓" : ""}</span></td>
              <td className="px-3 py-3">
                <SourceBadge row={row} />
                {row.batchId && <button type="button" disabled={!!edited || refreshing} className="ml-1.5 whitespace-nowrap text-xs text-indigo-700 disabled:text-slate-500" onClick={() => { setBatchId(row.batchId); setAccount(""); setFrom(""); setTo(""); }}>Batch {batchNumbers.get(row.batchId) ?? "—"}</button>}
              </td>
              <td className="px-3 py-3"><button type="button" aria-label={`Edit ${row.payee || row.kind}`} disabled={!!edited || refreshing} className="text-indigo-700 disabled:text-slate-500" onClick={() => setEditing(row.id)}>Edit</button></td>
            </tr>)}</tbody>
          </table>
        </div>}
    </>}
  </main>;
}

function SourceBadge({ row }: { row: Transaction }) {
  return <span className={badgeStyle + (row.source === "mcp" ? " border-indigo-100 bg-indigo-50 text-indigo-700" : row.source === "card_payment" ? " border-green-200 bg-green-50 text-green-700" : " border-slate-200 bg-slate-50 text-slate-600")}>
    {row.source === "manual" ? "By hand" : row.source === "mcp" ? "MCP import" : row.source === "card_payment" ? "Card payment" : row.source}
  </span>;
}
