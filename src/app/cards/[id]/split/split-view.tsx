"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { useRef, useState } from "react";
import { balanceText, money } from "@/lib/run-format";
import type { getSplit } from "@/server/run-operations";
import { alertStyle, primaryButton, secondaryButton } from "../../../settings/form-styles";
import { submitMarkEntered } from "./actions";

type Snapshot = Extract<NonNullable<Awaited<ReturnType<typeof getSplit>>>, { kind: "run" }>;
type Props = Pick<Snapshot, "card" | "run" | "categories" | "totalCents">;

export function Split({ card, run, categories, totalCents }: Props) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [copied, setCopied] = useState(false);
  const saving = useRef(false);
  async function copy() {
    setCopied(false); setFailure(undefined);
    try {
      await navigator.clipboard.writeText(categories.map((category) => `${category.path}\t${balanceText(category.amountCents)}`).join("\n"));
      setCopied(true);
    } catch { setFailure("Unable to copy the split. Please try again."); }
  }
  async function markEntered() {
    if (saving.current) return;
    saving.current = true; setPending(true); setFailure(undefined);
    try {
      await submitMarkEntered(card.id, run.id);
      router.refresh();
      setFailure("This run has changed. Review the current split before marking it entered.");
    } catch (error) {
      if (isRedirectError(error)) throw error;
      setFailure("Unable to mark this split entered. Please try again.");
    } finally { saving.current = false; setPending(false); }
  }
  return <main className="mx-auto max-w-4xl px-6 py-10">
    <p className="mb-8 text-sm text-slate-500">✓ Upload → ✓ Reconcile → ✓ Categorize → <span className="font-medium text-indigo-700">4. Split</span></p>
    <h1 className="text-3xl font-semibold tracking-tight">{card.name}: split</h1>
    <p className="mb-8 mt-3 text-sm leading-6 text-slate-600">Enter these amounts as the split of the card payment in Goodbudget</p>
    <div className="mb-6 flex flex-wrap items-center justify-between gap-4"><section aria-label="Current balance" className="rounded-xl border border-slate-200 bg-white px-5 py-4"><h2 className="mb-2 text-sm font-medium text-slate-600">Current balance</h2><p className="text-2xl font-semibold tabular-nums">{money(run.balanceCents)}</p></section><div className="flex items-center gap-3"><span role="status" className="text-sm text-slate-500">{copied ? "Copied" : ""}</span><button type="button" className={secondaryButton} onClick={() => { void copy(); }}>Copy all</button></div></div>
    {failure && <p role="alert" className={`${alertStyle} mb-5`}>{failure}</p>}
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full text-left text-sm"><thead className="bg-slate-50 text-slate-500"><tr><th scope="col" className="px-5 py-3 font-medium">Category</th><th scope="col" className="px-5 py-3 text-right font-medium">Amount</th></tr></thead><tbody>{categories.map((category) => <tr key={category.id} className="border-t border-slate-100"><th scope="row" className="px-5 py-4 font-normal">{category.path}</th><td className="whitespace-nowrap px-5 py-4 text-right tabular-nums">{money(category.amountCents)}</td></tr>)}</tbody><tfoot><tr className="border-t border-slate-200 font-semibold"><th scope="row" className="px-5 py-4">Total</th><td className="whitespace-nowrap px-5 py-4 text-right tabular-nums">{money(totalCents)}</td></tr></tfoot></table></div>
    <p className="mt-5 text-sm text-slate-500">Zero-amount categories are hidden</p>
    <div className="mt-8 flex flex-wrap justify-between gap-4"><Link href={`/cards/${encodeURIComponent(card.id)}/categorize`} className={secondaryButton}>Back to categorize</Link>{run.step !== "Done" && <button type="button" className={primaryButton} disabled={pending} onClick={() => { void markEntered(); }}>Mark entered in Goodbudget</button>}</div>
  </main>;
}
