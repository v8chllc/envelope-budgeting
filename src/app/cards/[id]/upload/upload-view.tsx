"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { fileTooLarge, MAX_EXPORT_BYTES } from "@/lib/upload-limit";
import { amex } from "@/lib/transformers/amex";
import { chase } from "@/lib/transformers/chase";
import { normalizeBalance, type TransformResult } from "@/lib/transformers/shared";
import { money, transactionDate } from "@/lib/run-format";
import type { LoadError } from "@/server/run-operations";
import { alertStyle, fieldStyle, primaryButton, secondaryButton } from "../../../settings/form-styles";
import { submitUpload } from "./actions";

type Card = { id: string; name: string; format: "amex" | "chase" };
type Props = { card: Card; cards: Card[]; filename?: string; preview?: TransformResult; error?: LoadError; failure?: string; pending?: boolean; onCard?: (id: string) => void; onFile?: (file: File) => void; onBalance?: () => void; onSubmit?: (data: FormData) => Promise<void> };

export function UploadView({ card, cards, filename, preview, error, failure, pending, onCard, onFile, onBalance, onSubmit }: Props) {
  const format = card.format === "amex" ? "Amex" : "Chase";
  const problem = error && error.kind !== "balance_error" ? error : preview && preview.kind !== "rows" ? preview : undefined;
  const rows = preview?.kind === "rows" ? preview.rows : [];
  let zone = rows.length ? `${rows.length} rows · columns match the ${format} format · Drop another file to replace` : "or click to choose a file · Amex or Chase format";
  let message: string | undefined;
  if (problem?.kind === "columns_mismatch") {
    zone = `Columns don’t match the ${format} format · Drop another file to replace`;
    message = `This file’s columns don’t match the ${format} format, so nothing was loaded. Check that you picked the right card, then drop its export again.`;
  } else if (problem?.kind === "no_rows") {
    zone = "No transaction rows · Drop another file to replace";
    message = "This file has no transaction rows, so nothing was loaded. Download the export again from the issuer’s site.";
  } else if (problem?.kind === "missing_card") {
    message = "This card is no longer available, so nothing was loaded.";
  } else if (problem?.kind === "bad_row" && problem.reason === "description") {
    zone = `Row ${problem.row} can't be read · Drop another file to replace`;
    message = `Row ${problem.row} has a description that can't be read, so nothing was loaded.`;
  } else if (problem?.kind === "bad_row") {
    zone = `Row ${problem.row} can't be read · Drop another file to replace`;
    message = `Row ${problem.row} has a date or amount the ${format} format can't read, so nothing was loaded.`;
  }
  return <main className="mx-auto max-w-4xl px-6 py-10">
    <p className="mb-8 text-sm text-slate-500"><span className="font-medium text-indigo-700">1. Upload</span> → 2. Reconcile → 3. Categorize → 4. Split</p>
    <h1 className="text-3xl font-semibold tracking-tight">{card.name}: upload export</h1>
    <p className="mb-8 mt-3 text-sm leading-6 text-slate-600">Pick the card, enter its current balance from the issuer&apos;s site, then drop its CSV here</p>
    <form action={onSubmit} className="rounded-xl border border-slate-200 bg-white p-6">
      <div className="mb-6 grid gap-5 sm:grid-cols-2">
        <label htmlFor="upload-card" className="text-sm font-medium text-slate-700">Card<select id="upload-card" value={card.id} onChange={(event) => onCard?.(event.currentTarget.value)} disabled={pending} className={fieldStyle}>{cards.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <div><label htmlFor="upload-balance" className="text-sm font-medium text-slate-700">Current card balance<input id="upload-balance" name="balance" type="text" inputMode="decimal" placeholder="1,820.35" onChange={onBalance} disabled={pending} aria-invalid={error?.kind === "balance_error" || undefined} aria-describedby={error?.kind === "balance_error" ? "balance-error" : undefined} className={fieldStyle} /></label>
          {error?.kind === "balance_error" && <p id="balance-error" role="alert" className="mt-2 text-sm text-red-700">Enter the card balance, such as 1,820.35.</p>}
        </div>
      </div>
      <label htmlFor="upload-file" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); if (!pending) { const file = event.dataTransfer.files[0]; if (file) onFile?.(file); } }} className={`flex cursor-pointer flex-col items-center gap-2 rounded-xl border-2 border-dashed px-5 py-10 text-center focus-within:ring-2 focus-within:ring-indigo-300 ${problem ? "border-red-300 bg-red-50/40" : "border-indigo-200 bg-indigo-50/30"}`}>
        <input id="upload-file" name="file" type="file" accept=".csv,text/csv" disabled={pending} className="sr-only" onChange={(event) => { const file = event.currentTarget.files?.[0]; if (file) onFile?.(file); }} />
        <span className="text-sm font-medium text-slate-800">{filename ?? "Drop the card’s CSV export here"}</span>
        <span className="text-sm text-slate-500">{zone}</span>
      </label>
      {message && <p role="alert" className={alertStyle}>{message}</p>}
      {failure && <p role="alert" className={alertStyle}>{failure}</p>}
      {rows.length > 0 && !problem && <section className="mt-7"><h2 className="mb-3 text-sm font-medium text-slate-700">Preview: first 5 converted rows</h2><div className="overflow-x-auto rounded-lg border border-slate-200"><table className="w-full text-left text-sm"><thead className="bg-slate-50 text-slate-500"><tr>{["Date", "Description", "Debit", "Credit"].map((heading) => <th key={heading} scope="col" className="px-4 py-3 font-medium">{heading}</th>)}</tr></thead><tbody>{rows.slice(0, 5).map((row) => <tr key={row.position} className="border-t border-slate-100"><td className="whitespace-nowrap px-4 py-3 text-slate-600">{transactionDate(row.date)}</td><td className="px-4 py-3">{row.description}</td><td className="whitespace-nowrap px-4 py-3 tabular-nums">{row.amountCents >= 0 ? money(row.amountCents) : ""}</td><td className="whitespace-nowrap px-4 py-3 tabular-nums">{row.amountCents < 0 ? money(row.amountCents) : ""}</td></tr>)}</tbody></table></div></section>}
      <div className="mt-7 flex flex-wrap items-center justify-between gap-4"><p className="text-xs text-slate-500">Replaces this card&apos;s latest run</p><div className="flex gap-3"><Link href="/cards" className={secondaryButton}>Cancel</Link><button type="submit" disabled={pending || rows.length === 0 || Boolean(problem)} className={primaryButton}>{rows.length ? `Load ${rows.length} rows` : "Load rows"}</button></div></div>
    </form>
  </main>;
}

export function Upload({ card, cards }: { card: Card; cards: Card[] }) {
  const router = useRouter();
  const selection = useRef(0);
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<TransformResult>();
  const [error, setError] = useState<LoadError>();
  const [failure, setFailure] = useState<string>();
  const [pending, setPending] = useState(false);
  async function choose(file: File) {
    const current = ++selection.current;
    setFile(file); setPreview(undefined); setError(undefined); setFailure(undefined); setPending(true);
    try {
      if (fileTooLarge(file.size)) { setFailure(`This file is too large. Choose an export of at most ${MAX_EXPORT_BYTES.toLocaleString("en-US")} bytes.`); return; }
      const csv = await file.text();
      if (selection.current === current) setPreview(card.format === "amex" ? amex(csv) : chase(csv));
    } catch { if (selection.current === current) setFailure("This file can't be read. Choose its export again."); }
    finally { if (selection.current === current) setPending(false); }
  }
  async function submit(data: FormData) {
    if (!file || pending || preview?.kind !== "rows") return;
    data.set("file", file, "export.csv");
    const balance = data.get("balance");
    const normalized = typeof balance === "string" ? normalizeBalance(balance) : null;
    if (normalized === null) { setError({ kind: "balance_error" }); return; }
    data.set("balance", normalized);
    setError(undefined); setFailure(undefined); setPending(true);
    try { setError(await submitUpload(card.id, data)); }
    catch (cause) { if (isRedirectError(cause)) throw cause; setFailure("Unable to load this export. Please try again."); }
    finally { setPending(false); }
  }
  return <UploadView card={card} cards={cards} filename={file?.name} preview={preview} error={error} failure={failure} pending={pending} onFile={(file) => { void choose(file); }} onBalance={() => setError(undefined)} onCard={(id) => router.push(`/cards/${encodeURIComponent(id)}/upload`)} onSubmit={submit} />;
}
