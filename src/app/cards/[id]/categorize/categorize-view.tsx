"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { money, transactionDate } from "@/lib/run-format";
import { setRowEnvelope, type getCategorize } from "@/server/run-operations";
import { alertStyle, fieldStyle, primaryButton, secondaryButton } from "../../../settings/form-styles";

type Snapshot = Extract<NonNullable<Awaited<ReturnType<typeof getCategorize>>>, { kind: "run" }>;
type Props = Pick<Snapshot, "card" | "rows" | "categories">;

export function Categorize({ card, rows: initialRows, categories }: Props) {
  const router = useRouter();
  const [rows, setRows] = useState(initialRows);
  const [snapshot, setSnapshot] = useState(initialRows);
  if (snapshot !== initialRows) { setSnapshot(initialRows); setRows(initialRows); }
  const [opened, setOpened] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const saving = useRef(false);
  const count = rows.filter((row) => row.envelopeId !== null).length;
  // Unicode case folding keeps context-sensitive case forms equivalent; escape
  // the query so punctuation still means a literal substring.
  const query = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  const filtered = categories.filter((category) => query.test(category.path));
  const groups = [...new Map(filtered.map((category) => [category.folderId, category.group]))];
  async function choose(rowId: string, envelopeId: string) {
    if (saving.current) return;
    saving.current = true; setPending(true); setFailure(undefined);
    try {
      const result = await setRowEnvelope(card.id, rowId, envelopeId);
      if (!result || "error" in result) { router.refresh(); throw new Error("Save failed"); }
      setRows((current) => current.map((row) => row.id === rowId ? { ...row, envelopeId } : row));
      setOpened(null); setSearch(""); router.refresh();
    } catch { setFailure("Unable to save this category. Please try again."); }
    finally { saving.current = false; setPending(false); }
  }
  const base = `/cards/${encodeURIComponent(card.id)}`;
  return <main className="mx-auto max-w-6xl px-6 py-10">
    <p className="mb-8 text-sm text-slate-500">✓ Upload → ✓ Reconcile → <span className="font-medium text-indigo-700">3. Categorize</span> → 4. Split</p>
    <h1 className="text-3xl font-semibold tracking-tight">{card.name}: categorize</h1>
    <p aria-live="polite" className="mb-8 mt-3 text-sm leading-6 text-slate-600">{count} of {rows.length} open rows categorized</p>
    {failure && <p role="alert" className={`${alertStyle} mb-5`}>{failure}</p>}
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full text-left text-sm"><thead className="bg-slate-50 text-slate-500"><tr>{["Date", "Description", "Amount", "Category"].map((heading) => <th key={heading} scope="col" className="px-5 py-3 font-medium">{heading}</th>)}</tr></thead><tbody>{rows.map((row) => {
      const selected = categories.find((category) => category.id === row.envelopeId);
      const pickerId = `category-picker-${row.id}`;
      return <tr key={row.id} className="border-t border-slate-100"><td className="whitespace-nowrap px-5 py-4 text-slate-600">{transactionDate(row.date)}</td><td className="px-5 py-4">{row.description}</td><td className="whitespace-nowrap px-5 py-4 tabular-nums">{money(row.amountCents)}</td><td className="min-w-64 px-5 py-4">
        <button type="button" aria-label={`Category for ${row.description}: ${selected?.path ?? "Choose a category"}`} aria-expanded={opened === row.id} aria-controls={pickerId} disabled={pending} className={`${secondaryButton} w-full text-left`} onClick={() => { setOpened(opened === row.id ? null : row.id); setSearch(""); }}>{selected?.path ?? "Choose a category"}</button>
        {opened === row.id && <div id={pickerId} className="mt-2 rounded-lg border border-slate-200 bg-white p-3" onKeyDown={(event) => { if (event.key === "Escape") setOpened(null); }}>
          <label htmlFor={`${pickerId}-search`} className="text-sm font-medium text-slate-600">Search categories</label><input id={`${pickerId}-search`} type="search" autoFocus disabled={pending} value={search} onChange={(event) => setSearch(event.currentTarget.value)} className={fieldStyle} />
          <div className="mt-3 max-h-64 overflow-y-auto">{groups.map(([folderId, group]) => <section key={folderId === null ? "root" : `folder:${folderId}`} aria-label={group ?? "Top-level categories"}>{group !== null && <h2 className="px-2 py-2 text-xs font-semibold text-slate-500">{group}</h2>}{filtered.filter((category) => category.folderId === folderId).map((category) => <button key={category.id} type="button" disabled={pending} className="block w-full rounded-md px-2 py-2 text-left text-sm hover:bg-indigo-50 disabled:opacity-60" onClick={() => { void choose(row.id, category.id); }}>{category.path}</button>)}</section>)}{filtered.length === 0 && <p className="px-2 py-2 text-sm text-slate-500">No categories found.</p>}</div>
        </div>}
      </td></tr>;
    })}</tbody></table></div>
    <p className="mt-5 text-sm text-slate-500">Every open row needs a category before the split</p>
    <div className="mt-8 flex flex-wrap justify-between gap-4"><Link href={`${base}/reconcile`} className={secondaryButton}>Back to reconcile</Link>{count === rows.length && !pending ? <Link href={`${base}/split`} className={primaryButton}>Continue to split</Link> : <button type="button" disabled className={primaryButton}>Continue to split</button>}</div>
  </main>;
}
