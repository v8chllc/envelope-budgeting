"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { compareNames } from "@/lib/budget-tree";
import { addCard, editCard, deleteCard } from "@/server/budget-operations";
import { alertStyle, deleteButton, fieldStyle, formStyle, primaryButton, secondaryButton } from "../form-styles";

type Card = { id: string; name: string; format: "amex" | "chase" };
type Submit = (event: FormEvent<HTMLFormElement>) => void;

export function CardForm({ card, error, pending, onSubmit, onDelete, onCancel }: { card?: Card; error?: string; pending?: boolean; onSubmit?: Submit; onDelete?: () => void; onCancel?: () => void }) {
  return <form method="post" onSubmit={onSubmit} className={formStyle} aria-label={card ? "Edit card" : "Add card"}>
    <div className="grid gap-4 sm:grid-cols-2">
      <label htmlFor="card-name" className="block text-sm font-medium text-slate-700">Name<input id="card-name" name="name" defaultValue={card?.name ?? ""} className={fieldStyle} disabled={pending} /></label>
      <label htmlFor="card-format" className="block text-sm font-medium text-slate-700">Issuer format
        <select id="card-format" name="format" defaultValue={card?.format ?? "amex"} className={fieldStyle} disabled={pending}><option value="amex">American Express</option><option value="chase">Chase</option></select>
      </label>
    </div>
    <div className="mt-4 flex flex-wrap gap-2"><button type="submit" className={primaryButton} disabled={pending}>Save</button>{card && <button type="button" onClick={onDelete} className={deleteButton} disabled={pending}>Delete</button>}<button type="button" onClick={onCancel} className={secondaryButton} disabled={pending}>Cancel</button></div>
    {error && <p role="alert" className={alertStyle}>{error}</p>}
  </form>;
}

export function CardsView({ cards, editor, error, pending, onAdd, onEdit, onSubmit, onDelete, onCancel }: { cards: Card[]; editor?: { card?: Card } | null; error?: string; pending?: boolean; onAdd?: () => void; onEdit?: (card: Card) => void; onSubmit?: Submit; onDelete?: () => void; onCancel?: () => void }) {
  return <section>
    <p className="mb-6 max-w-3xl text-sm leading-6 text-slate-600">Each card uses its issuer’s export format, Amex or Chase. The app reads that format’s columns and sign rule.</p>
    <button type="button" onClick={onAdd} className={primaryButton} disabled={pending}>Add card</button>
    {editor && <div className="mt-5"><CardForm key={editor.card?.id ?? "new"} card={editor.card} error={error} pending={pending} onSubmit={onSubmit} onDelete={onDelete} onCancel={onCancel} /></div>}
    <div className="mt-6 overflow-x-auto rounded-xl border border-slate-200 bg-white">
      {cards.length ? <table className="w-full text-left text-sm"><thead className="bg-slate-50 text-slate-500"><tr><th scope="col" className="px-5 py-3 font-medium">Card</th><th scope="col" className="px-5 py-3 font-medium">Issuer format</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{[...cards].sort(compareNames).map((card) => <tr key={card.id} className="border-t border-slate-100"><td className="px-5 py-4">{card.name}</td><td className="px-5 py-4 text-slate-600">{card.format === "amex" ? "American Express" : "Chase"}</td><td className="px-5 py-3 text-right"><button type="button" className="font-medium text-indigo-700 hover:text-indigo-900 disabled:opacity-60" onClick={() => onEdit?.(card)} disabled={pending}>Edit</button></td></tr>)}</tbody>
      </table> : <p className="px-5 py-8 text-sm text-slate-500">No cards yet. Add a card for each issuer export you reconcile.</p>}
    </div>
  </section>;
}

export function Cards({ cards }: { cards: Card[] }) {
  const router = useRouter();
  const [editor, setEditor] = useState<{ card?: Card } | null>(null);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  async function run(operation: () => ReturnType<typeof addCard>) {
    if (pending) return;
    setPending(true); setError(undefined);
    try {
      const result = await operation();
      if (result && "ok" in result) { setEditor(null); router.refresh(); }
      else { setError(result && "error" in result ? result.error : "Refresh the page and try again."); if (!result) router.refresh(); }
    } catch { setError("We couldn't save this change. Try again."); }
    finally { setPending(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const input = { name: String(data.get("name") ?? ""), format: data.get("format") === "chase" ? "chase" as const : "amex" as const };
    const selected = editor?.card;
    void run(() => selected ? editCard(selected.id, input) : addCard(input));
  }
  return <CardsView cards={cards} editor={editor} error={error} pending={pending} onSubmit={submit}
    onAdd={() => { setEditor({}); setError(undefined); }} onEdit={(card) => { setEditor({ card }); setError(undefined); }}
    onCancel={() => { setEditor(null); setError(undefined); }} onDelete={() => { const selected = editor?.card; if (selected) void run(() => deleteCard(selected.id)); }} />;
}
