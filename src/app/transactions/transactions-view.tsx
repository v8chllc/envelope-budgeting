"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { TransactionEditor } from "./transaction-editor";
import { BatchPanel } from "./batch-panel";
import { useState, useTransition } from "react";
import { money, transactionDate } from "@/lib/run-format";
import type { getAccounts, getBatches, getTags, getTransactions } from "@/server/ledger-operations";
import { badgeStyle, secondaryButton } from "./styles";

export type Transaction = NonNullable<Awaited<ReturnType<typeof getTransactions>>>[number];
export type TransactionsProps = {
  initialAccount?: string;
  accounts: Pick<NonNullable<Awaited<ReturnType<typeof getAccounts>>>[number], "id" | "name" | "tagId">[];
  tags: Pick<NonNullable<Awaited<ReturnType<typeof getTags>>>[number], "id" | "name">[];
  transactions: Transaction[];
  batches: NonNullable<Awaited<ReturnType<typeof getBatches>>>;
  categories: { id: string; path: string }[];
  recorded: Record<string, Date>;
  batchEdits: Record<string, { id: string; payee: string; date: string; at: Date }>;
};

const filterStyle = "block rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-normal";


export function TransactionsView({ initialAccount = "", accounts, tags, transactions, batches, categories, recorded, batchEdits }: TransactionsProps) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [editing, setEditing] = useState<string | null>(null);
  const [expandedRows, setExpandedRows] = useState(new Set<string>());
  function toggleLines(id: string) {
    setExpandedRows((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const [batchId, setBatchId] = useState<string | null>(null);
  const [refusedBatch, setRefusedBatch] = useState<string | null>(null);
  const [account, setAccount] = useState(initialAccount);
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

  const accountFilter = <label className="space-y-2 font-medium">Account
    <select className={filterStyle + " w-[200px]"} value={account} onChange={(event) => setAccount(event.target.value)}>
      <option value="">All accounts</option>
      {accounts.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </select>
  </label>;

  return <main className="mx-auto max-w-[90rem] min-h-[calc(100dvh-53px)] space-y-4 bg-gray-50 px-6 py-8 text-gray-900 lg:px-12">
    <div><h1 className="text-3xl font-bold">Transactions</h1>
    <p className="mt-1 text-sm text-gray-500">Money in and out of every account. Correct a transaction here; Claude adds them through the MCP server.</p></div>
    {refreshing && <p role="status" className="mt-2 text-sm text-gray-500">Refreshing transactions…</p>}
    {transactions.length === 0 && !selectedBatch ? <>
      {initialAccount && <div className="flex flex-wrap items-start gap-3 text-sm">{accountFilter}</div>}
      <section className="space-y-2 rounded-lg border border-gray-200 bg-white px-6 py-12 text-center">
        <h2 className="text-xl font-semibold">No transactions yet</h2>
        <p className="text-sm text-gray-500">Claude adds bank transactions through the MCP server. Recording a card payment from its split adds one too.</p>
        <div className="pt-2"><Link href="/cards" className={secondaryButton}>Go to Cards</Link></div>
      </section>
    </> : <>
      {edited ? <TransactionEditor key={edited.id} transaction={edited} accounts={accounts} tags={tags} categories={categories} source={<><SourceBadge row={edited} />{editedBatch && <span className="text-xs text-gray-500">Batch {batchNumbers.get(editedBatch.id)}, imported {new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" }).format(editedBatch.createdAt)}</span>}{!editedBatch && recorded[edited.id] && <span className="text-xs font-medium text-gray-500">Recorded {new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" }).format(recorded[edited.id])}</span>}</>} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); startRefresh(() => router.refresh()); }} /> : <div className="flex flex-wrap items-start gap-3 text-sm">
        {accountFilter}
        <label className="space-y-2 font-medium">From
          <input type="date" className={filterStyle + " w-[150px]"} value={from} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label className="space-y-2 font-medium">To
          <input type="date" className={filterStyle + " w-[150px]"} value={to} onChange={(event) => setTo(event.target.value)} />
        </label>
        {selectedBatch && <div className="flex items-center gap-2 py-2"><span className={badgeStyle + " border-indigo-100 bg-indigo-50 text-indigo-700"}>Batch {batchNumbers.get(selectedBatch.id)}</span><button className="text-indigo-700" onClick={() => { setBatchId(null); setRefusedBatch(null); }}>Clear</button></div>}
        <p className="ml-auto text-gray-500" aria-live="polite">{visible.length} {visible.length === 1 ? "transaction" : "transactions"}</p>
      </div>}
      {selectedBatch && !edited && <BatchPanel key={selectedBatch.id} batch={selectedBatch} number={batchNumbers.get(selectedBatch.id)!} editedMember={batchEdits[selectedBatch.id]} onRefused={() => setRefusedBatch(selectedBatch.id)} transactions={transactions} accounts={accounts} refreshing={refreshing} onDone={() => { setBatchId(null); startRefresh(() => router.refresh()); }} />}
      {visible.length === 0 ? <p className="rounded-lg border border-gray-200 bg-white p-8 text-center text-sm text-gray-500">No transactions match these filters.</p> :
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="w-full min-w-[1080px] text-left text-sm">
            <colgroup>{[64, 144, 186, 104, 262, 80, 60].map((width, index) => <col key={index} style={{ width }} />)}<col /><col style={{ width: 60 }} /></colgroup>
            <thead className="bg-gray-50 text-xs text-gray-500"><tr>
              {["Date", "Account", "Payee", "Amount", "Lines", "Tag", "Cleared", "Source"].map((heading) => <th scope="col" key={heading} className="px-2 py-2.5 font-medium first:pl-5">{heading}</th>)}
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr></thead>
            <tbody>{visible.map((row) => <tr key={row.id} className={`border-t border-gray-200 ${editing === row.id ? "bg-indigo-50" : ""}`}>
              <td className="whitespace-nowrap py-3 pl-5 pr-2" title={row.date}>{transactionDate(row.date)}</td>
              <td className="px-2 py-3 text-gray-600">{accountNames.get(row.accountId) ?? "Unknown account"}</td>
              <th scope="row" aria-label={row.payee || (row.kind === "transfer" ? "Transfer" : "—")} className="px-2 py-3 font-medium"><span>{row.payee || (row.kind === "transfer" ? "Transfer" : "—")}</span>{refusedBatch === row.batchId && row.batchId && batchEdits[row.batchId]?.id === row.id && <div className="mt-0.5"><span className={badgeStyle + " border-amber-200 bg-amber-50 text-amber-800"}>Edited {new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" }).format(batchEdits[row.batchId].at)}</span></div>}</th>
              <td className={`whitespace-nowrap px-2 py-3 tabular-nums ${row.amountCents > 0 ? "text-green-700" : ""}`}>{row.amountCents > 0 ? "+" : ""}{money(row.amountCents)}</td>
              <td className="px-2 py-3 text-gray-600">
                <TransactionLines row={row} accountNames={accountNames} categoryPaths={categoryPaths} expanded={expandedRows.has(row.id)} onToggle={() => toggleLines(row.id)} />
              </td>
              <td className="px-2 py-3">{row.tagId ? <span className={badgeStyle + (tags.length > 1 && row.tagId !== tags[0].id ? " border-gray-200 bg-gray-50 text-gray-600" : " border-indigo-100 bg-indigo-50 text-indigo-700")}>{tagNames.get(row.tagId) ?? "Unknown tag"}</span> : "—"}</td>
              <td className="px-2 py-3"><span aria-label={row.cleared ? "Cleared" : "Not cleared"} className={`inline-flex size-4 items-center justify-center rounded border text-xs ${row.cleared ? "border-indigo-600 bg-indigo-600 text-white" : "border-gray-300 bg-white"}`}>{row.cleared ? "✓" : ""}</span></td>
              <td className="px-2 py-3">
                <SourceBadge row={row} />
                {row.batchId && <button type="button" disabled={!!edited || refreshing} className={`ml-1.5 whitespace-nowrap text-xs font-medium disabled:text-gray-500 ${selectedBatch || edited || batchNumbers.get(row.batchId) !== batches.length ? "text-gray-500" : "text-indigo-700"}`} onClick={() => { setBatchId(row.batchId); setAccount(""); setFrom(""); setTo(""); }}>Batch {batchNumbers.get(row.batchId) ?? "—"}</button>}
              </td>
              <td className="px-2 py-3"><button type="button" aria-label={`Edit ${row.payee || row.kind}`} disabled={!!edited || refreshing} className="pr-3 font-medium text-indigo-700 disabled:text-gray-500" onClick={() => setEditing(row.id)}>Edit</button></td>
            </tr>)}</tbody>
          </table>
        </div>}
    </>}
  </main>;
}

function TransactionLines({ row, accountNames, categoryPaths, expanded, onToggle }: {
  row: Transaction; accountNames: Map<string, string>; categoryPaths: Map<string, string>; expanded: boolean; onToggle: () => void;
}) {
  if (row.kind === "transfer") return `Transfer ${row.amountCents > 0 ? "from" : "to"} ${accountNames.get(row.otherAccountId!) ?? "Unknown account"}`;
  const hasHiddenLines = row.lines.length > 2;
  const lines = hasHiddenLines && !expanded ? row.lines.slice(0, 1) : row.lines;
  const absolute = row.lines.every((line) => line.amountCents === 0 || Math.sign(line.amountCents) === Math.sign(row.amountCents));
  return <>
    {lines.map((line) => <div key={line.position}>
      {line.envelopeId ? categoryPaths.get(line.envelopeId) ?? "Unknown category" : row.kind === "adjustment" ? "Adjustment, to Available" : "Available"}
      {row.lines.length > 1 && <span> {money(absolute ? Math.abs(line.amountCents) : line.amountCents)}</span>}
    </div>)}
    {hasHiddenLines && <button type="button" aria-expanded={expanded} className="font-medium text-indigo-700 underline-offset-2 hover:underline" onClick={onToggle}>
      {expanded ? "Hide lines" : `and ${row.lines.length - 1} more lines`}
    </button>}
  </>;
}

function SourceBadge({ row }: { row: Transaction }) {
  return <span className={badgeStyle + (row.source === "mcp" ? " border-indigo-100 bg-indigo-50 text-indigo-700" : row.source === "card_payment" ? " border-green-200 bg-green-50 text-green-700" : " border-gray-200 bg-gray-50 text-gray-600")}>
    {row.source === "manual" ? "By hand" : row.source === "mcp" ? "MCP import" : row.source === "card_payment" ? "Card payment" : row.source}
  </span>;
}
