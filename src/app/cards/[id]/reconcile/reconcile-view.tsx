"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { money, transactionDate, uploadDate } from "@/lib/run-format";
import { parseCents } from "@/lib/transformers/shared";
import { setRowOpen, updateRunBalance, type getReconcile } from "@/server/run-operations";
import { alertStyle, fieldStyle, primaryButton, secondaryButton } from "../../../settings/form-styles";

type Snapshot = Extract<NonNullable<Awaited<ReturnType<typeof getReconcile>>>, { kind: "run" }>;
type Props = Pick<Snapshot, "card" | "run" | "rows">;
function balanceText(cents: number) {
  return `${cents < 0 ? "-" : ""}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
}

export function Reconcile({ card, run, rows: initialRows }: Props) {
  const router = useRouter();
  const [confirmedRows, setConfirmedRows] = useState(initialRows);
  const [shown, setShown] = useState(10);
  const [balance, setBalance] = useState(run.balanceCents);
  const [pendingTick, setPendingTick] = useState<{ id: string; open: boolean } | null>(null);
  const [snapshot, setSnapshot] = useState({ rows: initialRows, balance: run.balanceCents });
  if (snapshot.rows !== initialRows || snapshot.balance !== run.balanceCents) {
    setSnapshot({ rows: initialRows, balance: run.balanceCents });
    setConfirmedRows(initialRows); setBalance(run.balanceCents);
  }
  const [editing, setEditing] = useState(false);
  const [entered, setEntered] = useState(balanceText(balance));
  const [balanceError, setBalanceError] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const rows = pendingTick ? confirmedRows.map((row) => row.id === pendingTick.id ? { ...row, open: pendingTick.open } : row) : confirmedRows;
  const openTotal = rows.reduce((total, row) => total + (row.open ? BigInt(row.amountCents) : BigInt(0)), BigInt(0));
  const difference = BigInt(balance) - openTotal;
  async function tick(id: string, open: boolean) {
    if (saving.current) return;
    saving.current = true; setPending(true); setFailure(undefined);
    setPendingTick({ id, open });
    try {
      const result = await setRowOpen(card.id, id, open);
      if (!result || "error" in result) { router.refresh(); throw new Error("Save failed"); }
      setConfirmedRows((current) => current.map((row) => row.id === id ? { ...row, open } : row));
      router.refresh();
    } catch {
      setFailure("Unable to save this row. Please try again.");
    } finally { setPendingTick(null); saving.current = false; setPending(false); }
  }
  async function saveBalance() {
    if (saving.current) return;
    saving.current = true; setPending(true); setFailure(undefined); setBalanceError(false);
    try {
      const result = await updateRunBalance(card.id, entered, run.id);
      if (result && "error" in result && result.error.kind === "balance_error") { setBalanceError(true); return; }
      if (result && "error" in result && result.error.kind === "conflict") {
        setFailure("This card has a new upload. Your balance was not saved.");
        setEditing(false); router.refresh(); return;
      }
      const cents = parseCents(entered);
      if (!result || "error" in result || cents === null) throw new Error("Save failed");
      setBalance(cents); setEditing(false); router.refresh();
    } catch { setFailure("Unable to save the card balance. Please try again."); }
    finally { saving.current = false; setPending(false); }
  }
  return <main className="mx-auto max-w-6xl px-6 py-10">
    <p className="mb-8 text-sm text-slate-500">✓ Upload → <span className="font-medium text-indigo-700">2. Reconcile</span> → 3. Categorize → 4. Split</p>
    <h1 className="text-3xl font-semibold tracking-tight">{card.name}: reconcile</h1>
    <p className="mb-8 mt-3 text-sm leading-6 text-slate-600">{rows.length} rows loaded {uploadDate(run.uploadedAt)} · Tick the rows that make up the balance</p>
    <div className="mb-8 grid gap-4 sm:grid-cols-3">
      <section aria-label="Card balance" className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="mb-3 flex items-center justify-between gap-3"><h2 className="text-sm font-medium text-slate-600">Card balance</h2><button type="button" disabled={pending} className="text-sm font-medium text-indigo-700 disabled:opacity-50" onClick={() => { if (editing) void saveBalance(); else { setEntered(balanceText(balance)); setBalanceError(false); setEditing(true); } }}>{editing ? "Done" : "Edit"}</button></div>
        {editing ? <><label htmlFor="reconcile-balance" className="sr-only">Card balance</label><input id="reconcile-balance" type="text" inputMode="decimal" value={entered} onChange={(event) => { setEntered(event.currentTarget.value); setBalanceError(false); }} disabled={pending} aria-invalid={balanceError || undefined} aria-describedby={balanceError ? "balance-error" : undefined} className={fieldStyle} />{balanceError && <p id="balance-error" role="alert" className="mt-2 text-sm text-red-700">Enter the card balance, such as 1,820.35.</p>}</> : <p className="text-2xl font-semibold tabular-nums">{money(balance)}</p>}
      </section>
      <section aria-label="Open total" className="rounded-xl border border-slate-200 bg-white p-5"><h2 className="mb-3 text-sm font-medium text-slate-600">Open total</h2><p className="text-2xl font-semibold tabular-nums">{money(openTotal)}</p></section>
      <section aria-label="Difference" className={`rounded-xl border p-5 ${difference !== BigInt(0) ? "border-indigo-200 bg-indigo-50" : "border-slate-200 bg-white"}`}><h2 className="mb-3 text-sm font-medium text-slate-600">Difference</h2><p aria-live="polite" className="text-2xl font-semibold tabular-nums">{money(difference)}</p></section>
    </div>
    {failure && <p role="alert" className={`${alertStyle} mb-5`}>{failure}</p>}
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full text-left text-sm"><thead className="bg-slate-50 text-slate-500"><tr>{["Open", "Date", "Description", "Debit", "Credit"].map((heading) => <th key={heading} scope="col" className="px-5 py-3 font-medium">{heading}</th>)}</tr></thead><tbody>{rows.slice(0, shown).map((row) => <tr key={row.id} className="border-t border-slate-100"><td className="px-5 py-4"><label className="inline-flex items-center gap-2 whitespace-nowrap text-slate-600"><input type="checkbox" checked={row.open} disabled={pending} onChange={(event) => { void tick(row.id, event.currentTarget.checked); }} className="accent-indigo-600" />{row.open ? "Open" : "Not open"}</label></td><td className="whitespace-nowrap px-5 py-4 text-slate-600">{transactionDate(row.date)}</td><td className="px-5 py-4">{row.description}</td><td className="whitespace-nowrap px-5 py-4 tabular-nums">{row.amountCents >= 0 ? money(row.amountCents) : ""}</td><td className="whitespace-nowrap px-5 py-4 tabular-nums">{row.amountCents < 0 ? money(row.amountCents) : ""}</td></tr>)}</tbody></table></div>
    <div className="mt-5 flex flex-wrap items-center justify-between gap-4"><p className="text-sm text-slate-500">Showing {Math.min(shown, rows.length)} of {rows.length} rows</p>{shown < rows.length && <button type="button" className={secondaryButton} onClick={() => setShown(shown + 10)}>Load more</button>}</div>
    <div className="mt-8 flex justify-end">{difference === BigInt(0) && !pending ? <Link href="/" className={primaryButton}>Continue to categorize</Link> : <button type="button" disabled className={primaryButton}>Continue to categorize</button>}</div>
  </main>;
}
