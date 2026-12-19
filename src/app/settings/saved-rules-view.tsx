"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { addNote, editNote, deleteNote, editMapping, deleteMapping } from "@/server/category-rules";
import { balanceText, money } from "@/lib/run-format";
import { compareNames } from "@/lib/budget-tree";
import type { Mapping, Note } from "@/lib/category-matching";
import { alertStyle, deleteButton, fieldStyle, formStyle, primaryButton, secondaryButton } from "./form-styles";

type Category = { id: string; path: string };
type Props = { categories: Category[] } & ({ kind: "mappings"; rows: Mapping[] } | { kind: "notes"; rows: Note[] });
type Editor = { row?: Mapping | Note };
type Submit = (event: FormEvent<HTMLFormElement>) => void;

function isNote(row: Mapping | Note): row is Note { return "amountCents" in row; }

function noteDate(date: string) {
  return new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

export function RuleForm({ kind, categories, row, error, pending, onSubmit, onDelete, onCancel }: {
  kind: Props["kind"]; categories: Category[]; row?: Mapping | Note; error?: string; pending?: boolean;
  onSubmit?: Submit; onDelete?: () => void; onCancel?: () => void;
}) {
  const note = row && isNote(row) ? row : undefined;
  const notes = kind === "notes";
  return <form method="post" onSubmit={onSubmit} className={formStyle} aria-label={notes ? row ? "Edit note" : "Add note" : "Edit mapping"}>
    <div className="grid gap-4 sm:grid-cols-2">
      <label className="block text-sm font-medium text-slate-700">{notes ? "Payee text" : "Match text"}
        {notes
          ? <input name="text" defaultValue={row?.text ?? ""} className={fieldStyle} disabled={pending} />
          : <textarea name="text" rows={1} defaultValue={row?.text ?? ""} className={`${fieldStyle} resize-y`} disabled={pending} />}
      </label>
      {notes && <>
        <label className="block text-sm font-medium text-slate-700">Amount
          <input name="amount" defaultValue={note ? balanceText(note.amountCents) : ""} className={fieldStyle} disabled={pending} inputMode="decimal" />
        </label>
        <label className="block text-sm font-medium text-slate-700">Date
          <input name="date" type="date" defaultValue={note?.date ?? ""} className={fieldStyle} disabled={pending} />
        </label>
      </>}
      <label className="block text-sm font-medium text-slate-700">Category
        <select name="envelopeId" defaultValue={row?.envelopeId ?? ""} className={fieldStyle} disabled={pending}>
          <option value="">Choose a category</option>
          {categories.map((category) => <option key={category.id} value={category.id}>{category.path}</option>)}
        </select>
      </label>
    </div>
    <p className="mt-4 text-sm leading-6 text-slate-600">{notes ? "Use part of the description your card shows. Enter a refund as a negative amount." : "Shorten the text to match more descriptions. Case and extra spaces don’t matter."}</p>
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="submit" className={primaryButton} disabled={pending}>Save</button>
      {row && <button type="button" className={deleteButton} disabled={pending} onClick={onDelete}>Delete</button>}
      <button type="button" className={secondaryButton} disabled={pending} onClick={onCancel}>Cancel</button>
    </div>
    {error && <p role="alert" className={alertStyle}>{error}</p>}
  </form>;
}

export function SavedRulesView({ editor, error, pending, onAdd, onEdit, onSubmit, onDelete, onCancel, ...props }: Props & {
  editor?: Editor | null; error?: string; pending?: boolean; onAdd?: () => void; onEdit?: (row: Mapping | Note) => void;
  onSubmit?: Submit; onDelete?: () => void; onCancel?: () => void;
}) {
  const notes = props.kind === "notes";
  const categoryPaths = new Map(props.categories.map((category) => [category.id, category.path]));
  const rows: (Mapping | Note)[] = [...props.rows].sort((a, b) =>
    (isNote(a) && isNote(b) ? b.date.localeCompare(a.date) : 0) ||
    compareNames({ name: a.text }, { name: b.text }) || a.id.localeCompare(b.id));
  return <section>
    <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
      <p className="text-sm leading-6 text-slate-600">{notes
        ? "Notes fill in a category for one purchase on import. The amount must match exactly; the date can be up to 3 days off."
        : "Mappings fill in a category on import when a description contains the match text. The longest match wins, and a note comes first."}</p>
      {notes && <button type="button" className={primaryButton} disabled={pending} onClick={onAdd}>Add note</button>}
    </div>
    {editor && <div className="mb-4"><RuleForm key={editor.row?.id ?? "new"} kind={props.kind} categories={props.categories} row={editor.row}
      error={error} pending={pending} onSubmit={onSubmit} onDelete={onDelete} onCancel={onCancel} /></div>}
    {rows.length ? <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
      <table className="w-full text-left text-sm">
        <thead className="bg-slate-50 text-slate-500"><tr>
          <th scope="col" className="px-5 py-3 font-medium">{notes ? "Payee text" : "Match text"}</th>
          {notes && <><th scope="col" className="px-5 py-3 font-medium">Amount</th><th scope="col" className="px-5 py-3 font-medium">Date</th></>}
          <th scope="col" className="px-5 py-3 font-medium">Category</th><th scope="col"><span className="sr-only">Actions</span></th>
        </tr></thead>
        <tbody>{rows.map((row) => <tr key={row.id} className="border-t border-slate-200">
          <td className="px-5 py-4">{row.text}</td>
          {isNote(row) && <><td className="whitespace-nowrap px-5 py-4 text-slate-600 tabular-nums">{money(row.amountCents)}</td><td className="whitespace-nowrap px-5 py-4 text-slate-600">{noteDate(row.date)}</td></>}
          <td className="px-5 py-4 text-slate-600">{categoryPaths.get(row.envelopeId)}</td>
          <td className="px-5 py-3 text-right"><button type="button" className={secondaryButton} disabled={pending} onClick={() => onEdit?.(row)}>Edit</button></td>
        </tr>)}</tbody>
      </table>
    </div> : <div className="rounded-lg border border-dashed border-slate-200 bg-white px-5 py-7 text-center">
      <p className="text-sm font-semibold">{notes ? "No notes yet" : "No mappings yet"}</p>
      <p className="mt-2 text-xs text-slate-600">{notes ? "Add a note when a purchase needs a different category than its payee usually gets." : "Tick “Remember for this payee” when you choose a category on Categorize."}</p>
    </div>}
  </section>;
}

export function SavedRules(props: Props) {
  const router = useRouter();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  async function run(operation: () => ReturnType<typeof addNote>) {
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      const result = await operation();
      if (result && "ok" in result) {
        setEditor(null);
        router.refresh();
      } else {
        setError(result && "error" in result ? result.error : "Refresh the page and try again.");
        if (!result) router.refresh();
      }
    } catch {
      setError("We couldn't save this change. Try again.");
    } finally {
      setPending(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const input = { text: String(data.get("text") ?? ""), envelopeId: String(data.get("envelopeId") ?? "") };
    const selected = editor?.row;
    if (props.kind === "mappings") {
      if (selected) {
        // A textarea normalizes line endings. Keep the stored description
        // verbatim when the user only changes its category.
        const text = selected.text.replace(/\r\n?/g, "\n") === input.text.replace(/\r\n?/g, "\n") ? selected.text : input.text;
        void run(() => editMapping(selected.id, { ...input, text }));
      }
    } else {
      const note = { ...input, amount: String(data.get("amount") ?? ""), date: String(data.get("date") ?? "") };
      void run(() => selected ? editNote(selected.id, note) : addNote(note));
    }
  }

  return <SavedRulesView {...props} editor={editor} error={error} pending={pending} onSubmit={submit}
    onAdd={() => { setEditor({}); setError(undefined); }}
    onEdit={(row) => { setEditor({ row }); setError(undefined); }}
    onCancel={() => { setEditor(null); setError(undefined); }}
    onDelete={() => {
      const row = editor?.row;
      if (row) void run(() => props.kind === "notes" ? deleteNote(row.id) : deleteMapping(row.id));
    }} />;
}
