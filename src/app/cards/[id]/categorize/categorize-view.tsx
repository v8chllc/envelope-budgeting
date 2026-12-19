"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { bulkCategorySelection } from "@/lib/bulk-category-selection";
import { money, transactionDate } from "@/lib/run-format";
import { caseFold } from "@/lib/case-fold";
import { setRowEnvelope, setRowsEnvelope, type getCategorize } from "@/server/run-operations";
import { alertStyle, fieldStyle, primaryButton, secondaryButton } from "../../../settings/form-styles";

type Snapshot = Extract<NonNullable<Awaited<ReturnType<typeof getCategorize>>>, { kind: "run" }>;
type Props = Pick<Snapshot, "card" | "rows" | "categories">;

const bulkPickerId = "bulk-category-picker";
const checkboxStyle = "size-4 accent-indigo-600 disabled:opacity-60";

function CategoryPicker({ id, categories, pending, bulk = false, onClose, onChoose }: {
  id: string;
  categories: Props["categories"];
  pending: boolean;
  bulk?: boolean;
  onClose: () => void;
  onChoose: (envelopeId: string, remember: boolean) => void;
}) {
  const [search, setSearch] = useState("");
  const [remember, setRemember] = useState(false);
  const query = caseFold(search);
  const filtered = categories.filter((category) => caseFold(category.path).includes(query));
  const groups = [...new Map(filtered.map((category) => [category.folderId, category.group]))];

  return <div id={id} className="absolute inset-x-0 z-10 mt-2 rounded-lg border border-slate-200 bg-white p-3 shadow-lg" onKeyDown={(event) => { if (event.key === "Escape" && !pending) onClose(); }}>
    <label htmlFor={`${id}-search`} className="text-sm font-medium text-slate-600">Search categories</label>
    <input id={`${id}-search`} type="search" autoFocus disabled={pending} value={search} onChange={(event) => setSearch(event.currentTarget.value)} className={fieldStyle} />
    <label className="mt-3 flex items-center gap-2 text-sm">
      <input type="checkbox" checked={remember} disabled={pending} className={checkboxStyle} onChange={(event) => setRemember(event.currentTarget.checked)} />
      {bulk ? "Remember for these payees" : "Remember for this payee"}
    </label>
    <div className="mt-3 max-h-96 overflow-y-auto border-t border-slate-200 pt-2">
      {groups.map(([folderId, group]) => <section key={folderId === null ? "root" : `folder:${folderId}`} aria-label={group ?? "Top-level categories"}>
        {group !== null && <h2 className="px-2 py-2 text-xs font-semibold text-slate-500">{group}</h2>}
        {filtered.filter((category) => category.folderId === folderId).map((category) => <button
          key={category.id}
          type="button"
          disabled={pending}
          className="block w-full rounded-md px-2 py-2 text-left text-sm hover:bg-indigo-50 disabled:opacity-60"
          onClick={() => onChoose(category.id, remember)}
        >{category.path}</button>)}
      </section>)}
      {filtered.length === 0 && <p className="px-2 py-2 text-sm text-slate-500">No categories found.</p>}
    </div>
  </div>;
}

export function Categorize({ card, rows: initialRows, categories }: Props) {
  const router = useRouter();
  const [rows, setRows] = useState(initialRows);
  const [snapshot, setSnapshot] = useState(initialRows);
  const [selectedIds, setSelectedIds] = useState(() => new Set<string>());
  const [opened, setOpened] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [bulkFailure, setBulkFailure] = useState(false);
  const saving = useRef(false);

  if (snapshot !== initialRows) {
    setSnapshot(initialRows);
    setRows(initialRows);
    const remaining = initialRows.filter((row) => selectedIds.has(row.id));
    if (remaining.length !== selectedIds.size) {
      if (remaining.length === 0) clearSelection();
      else setSelectedIds(new Set(remaining.map((row) => row.id)));
    }
  }

  const count = rows.filter((row) => row.envelopeId !== null).length;
  const allSelected = selectedIds.size > 0 && selectedIds.size === rows.length;

  function clearSelection() {
    setSelectedIds(new Set());
    setBulkFailure(false);
    if (opened === bulkPickerId) setOpened(null);
  }

  function toggleRow(rowId: string) {
    const next = new Set(selectedIds);
    if (next.has(rowId)) next.delete(rowId);
    else next.add(rowId);
    if (next.size === 0) clearSelection();
    else setSelectedIds(next);
  }

  function togglePicker(pickerId: string) {
    setOpened(opened === pickerId ? null : pickerId);
  }

  async function choose(envelopeId: string, remember: boolean, rowId?: string) {
    if (saving.current) return;
    const ids = rowId === undefined ? selectedIds : new Set([rowId]);
    saving.current = true;
    setPending(true);
    if (rowId !== undefined) setFailure(undefined);
    try {
      const result = rowId === undefined
        ? await setRowsEnvelope(card.id, bulkCategorySelection([...ids]), envelopeId, remember)
        : await setRowEnvelope(card.id, rowId, envelopeId, remember);
      if (!result || "error" in result) {
        if (rowId !== undefined) router.refresh();
        throw new Error("Save failed");
      }
      if (rowId === undefined) clearSelection();
      setRows((current) => current.map((row) => ids.has(row.id) ? { ...row, envelopeId, categorySource: null } : row));
      setOpened(null);
      setFailure(undefined);
      router.refresh();
    } catch {
      if (rowId === undefined) setBulkFailure(true);
      else setFailure("Unable to save this category. Please try again.");
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  const base = `/cards/${encodeURIComponent(card.id)}`;
  return <main className="mx-auto max-w-6xl px-6 py-10">
    <p className="mb-8 text-sm text-slate-500">✓ Upload → ✓ Reconcile → <span className="font-medium text-indigo-700">3. Categorize</span> → 4. Split</p>
    <h1 className="text-3xl font-semibold tracking-tight">{card.name}: categorize</h1>
    <p aria-live="polite" className={`mt-3 text-sm leading-6 text-slate-600 ${selectedIds.size ? "mb-4" : "mb-8"}`}>{count} of {rows.length} open rows categorized</p>
    {failure && <p role="alert" className={`${alertStyle} mb-5`}>{failure}</p>}
    {selectedIds.size > 0 && <div className="mb-4 rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span aria-live="polite" className="font-semibold">{selectedIds.size} {selectedIds.size === 1 ? "row selected" : "rows selected"}</span>
        <span id="bulk-category-label" className="text-slate-600">Set their category</span>
        <div className="relative w-full sm:w-80 lg:w-90">
          <button type="button" aria-describedby="bulk-category-label" aria-expanded={opened === bulkPickerId} aria-controls={bulkPickerId} disabled={pending}
            className={`${secondaryButton} flex w-full items-center justify-between gap-2 text-left`} onClick={() => togglePicker(bulkPickerId)}>
            Choose a category<span aria-hidden="true" className="text-slate-500">⌄</span>
          </button>
          {opened === bulkPickerId && <CategoryPicker id={bulkPickerId} categories={categories} pending={pending} bulk
            onClose={() => setOpened(null)} onChoose={(id, remember) => { void choose(id, remember); }} />}
        </div>
        <button type="button" disabled={pending} className={`${secondaryButton} ml-auto`} onClick={clearSelection}>Clear selection</button>
      </div>
      {bulkFailure && <p role="alert" className={alertStyle}>{"Couldn't save the category for these rows. Nothing was changed."}</p>}
    </div>}
    <div className="rounded-xl border border-slate-200 bg-white">
      <table className="w-full text-left text-sm">
        <thead className="bg-slate-50 text-slate-500"><tr>
          <th scope="col" className="py-3 pl-5">
            <input
              type="checkbox"
              aria-label="Select all rows"
              checked={allSelected}
              ref={(input) => { if (input) input.indeterminate = selectedIds.size > 0 && !allSelected; }}
              disabled={pending || rows.length === 0}
              className={checkboxStyle}
              onChange={() => {
                if (allSelected) clearSelection();
                else setSelectedIds(new Set(rows.map((row) => row.id)));
              }}
            />
          </th>
          {["Date", "Description", "Amount", "Category"].map((heading) => <th key={heading} scope="col" className="px-5 py-3 font-medium">{heading}</th>)}
        </tr></thead>
        <tbody>{rows.map((row) => {
          const category = categories.find((item) => item.id === row.envelopeId);
          const path = category?.path ?? "Choose a category";
          const pickerId = `category-picker-${row.id}`;
          const selected = selectedIds.has(row.id);
          return <tr key={row.id} className={`border-t border-slate-100 ${selected ? "bg-indigo-50" : ""}`}>
            <td className="py-4 pl-5">
              <input type="checkbox" aria-label={`Select ${row.description}`} checked={selected} disabled={pending}
                className={checkboxStyle} onChange={() => toggleRow(row.id)} />
            </td>
            <td className="whitespace-nowrap px-5 py-4 text-slate-600">{transactionDate(row.date)}</td>
            <td className="px-5 py-4">{row.description}</td>
            <td className="whitespace-nowrap px-5 py-4 tabular-nums">{money(row.amountCents)}</td>
            <td className="min-w-64 px-5 py-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative w-full sm:w-90 sm:max-w-full">
                  <button type="button" aria-label={`Category for ${row.description}: ${path}`} aria-expanded={opened === pickerId}
                    aria-controls={pickerId} disabled={pending} className={`${secondaryButton} w-full text-left`} onClick={() => togglePicker(pickerId)}>{path}</button>
                  {opened === pickerId && <CategoryPicker id={pickerId} categories={categories} pending={pending}
                    onClose={() => setOpened(null)} onChoose={(id, remember) => { void choose(id, remember, row.id); }} />}
                </div>
                {row.categorySource && <span className={`rounded-md border px-2 py-1 text-xs whitespace-nowrap ${row.categorySource === "note" ? "border-indigo-100 bg-indigo-50 text-indigo-700" : "border-slate-200 bg-slate-50 text-slate-600"}`}>
                  {row.categorySource === "note" ? "From note" : "From mapping"}
                </span>}
              </div>
            </td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    <p className="mt-5 text-sm text-slate-500">Every open row needs a category before the split</p>
    <div className="mt-8 flex flex-wrap justify-between gap-4"><Link href={`${base}/reconcile`} className={secondaryButton}>Back to reconcile</Link>{count === rows.length && !pending ? <Link href={`${base}/split`} className={primaryButton}>Continue to split</Link> : <button type="button" disabled className={primaryButton}>Continue to split</button>}</div>
  </main>;
}
