import Link from "next/link";
import { money, uploadDate } from "@/lib/run-format";
import type { getCardsHome } from "@/server/run-operations";
import { primaryButton } from "./settings/form-styles";
import { CardResetActions } from "./card-reset-actions";

type Cards = NonNullable<Awaited<ReturnType<typeof getCardsHome>>>;
export function CardsHome({ cards }: { cards: Cards }) {
  return <main className="mx-auto max-w-6xl px-6 py-10">
    <h1 className="text-3xl font-semibold tracking-tight">Cards</h1>
    <p className="mb-8 mt-3 text-sm leading-6 text-slate-600">Each card&apos;s latest run. A new upload starts a new run.</p>
    {cards.length ? <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full text-left text-sm">
      <thead className="bg-slate-50 text-slate-500"><tr>{["Card", "Last upload", "Balance", "Open total", "Difference", "Step"].map((heading) => <th scope="col" key={heading} className="whitespace-nowrap px-5 py-3 font-medium">{heading}</th>)}<th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{cards.map((card) => <tr key={card.id} className="border-t border-slate-100">
        <th scope="row" className="whitespace-nowrap px-5 py-4 font-medium">{card.name}</th>
        <td className="whitespace-nowrap px-5 py-4 text-slate-600">{card.run ? uploadDate(card.run.uploadedAt) : "—"}</td>
        <td className="whitespace-nowrap px-5 py-4 tabular-nums">{card.run ? money(card.run.balanceCents) : "—"}</td>
        <td className="whitespace-nowrap px-5 py-4 tabular-nums">{card.run ? money(card.run.openTotalCents) : "—"}</td>
        <td className="whitespace-nowrap px-5 py-4 tabular-nums">{card.run ? money(card.run.differenceCents) : "—"}</td>
        <td className="whitespace-nowrap px-5 py-4"><span className={`rounded-full px-2.5 py-1 text-xs font-medium ${card.run?.step === "Done" ? "bg-emerald-50 text-emerald-700" : "bg-indigo-50 text-indigo-700"}`}>{card.run?.step ?? "Upload"}</span></td>
        <td className="whitespace-nowrap px-5 py-4 text-right">{!card.run
          ? <div className="flex items-center justify-end"><Link className="font-medium text-indigo-700 hover:text-indigo-900" href={`/cards/${encodeURIComponent(card.id)}/upload`}>Upload export</Link></div>
          : <CardResetActions cardId={card.id} cardName={card.name} runId={card.run.id}>
            {card.run.step === "Reconcile" || card.run.step === "Categorize"
              ? <Link className="font-medium text-indigo-700 hover:text-indigo-900" href={`/cards/${encodeURIComponent(card.id)}/${card.run.step === "Reconcile" ? "reconcile" : "categorize"}`}>Continue</Link>
              : <><Link className="font-medium text-indigo-700 hover:text-indigo-900" href={`/cards/${encodeURIComponent(card.id)}/split`}>View split</Link><Link className="text-slate-600 hover:text-slate-900" href={`/cards/${encodeURIComponent(card.id)}/upload`}>Upload export</Link></>}
          </CardResetActions>}</td>
      </tr>)}</tbody>
    </table></div> : <section className="rounded-xl border border-slate-200 bg-white px-6 py-12 text-center">
      <h2 className="text-lg font-semibold">No cards yet</h2><p className="mb-6 mt-2 text-sm text-slate-600">Add a card in Settings, then upload its first export here.</p><Link href="/settings/cards" className={primaryButton}>Add a card</Link>
    </section>}
  </main>;
}
