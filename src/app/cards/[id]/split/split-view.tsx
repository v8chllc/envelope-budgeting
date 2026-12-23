"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { useRef, useState, type FormEvent } from "react";
import { balanceText, money } from "@/lib/run-format";
import type { getSplit } from "@/server/run-operations";
import { alertStyle, fieldStyle, primaryButton, secondaryButton } from "../../../settings/form-styles";
import { submitMarkEntered, submitRecordPayment } from "./actions";

type Snapshot = Extract<NonNullable<Awaited<ReturnType<typeof getSplit>>>, { kind: "run" }>;
type Props = Pick<Snapshot, "card" | "run" | "categories" | "totalCents" | "inLedgerRange" | "paymentOptions" | "payment">;

export function Split({ card, run, categories, totalCents, inLedgerRange, paymentOptions, payment }: Props) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [copied, setCopied] = useState(false);
  const saving = useRef(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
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
  return <main className="mx-auto max-w-[1280px] px-6 py-8 sm:px-12">
    <ol aria-label="Card run steps" className="mb-6 flex flex-wrap items-center gap-2 text-xs text-slate-700">
      {["Upload", "Reconcile", "Categorize"].map(step => <li key={step} className="flex items-center gap-2">
        <span className="rounded-full border border-slate-200 bg-white px-3 py-1.5">✓ {step}</span><span aria-hidden="true">→</span>
      </li>)}
      <li aria-current="step" className="rounded-full bg-indigo-600 px-3 py-1.5 font-medium text-white">4. Split</li>
    </ol>
    <h1 className="text-3xl font-semibold tracking-tight">{card.name}: split</h1>
    <p className="mb-4 mt-1 text-sm leading-6 text-slate-600">Record this split as the card payment, and enter the same split in Goodbudget until the cutover.</p>
    {failure && <p role="alert" className={`${alertStyle} mb-5`}>{failure}</p>}
    <div className="grid items-start gap-4 lg:grid-cols-[1.21fr_1fr]">
      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
          <section aria-label="Current balance"><h2 className="mb-1 text-xs font-medium text-slate-600">Current balance</h2><p className="text-xl font-semibold tabular-nums">{money(run.balanceCents)}</p></section>
          <div className="flex items-center gap-3"><span role="status" className="text-sm text-slate-500">{copied ? "Copied" : ""}</span><button type="button" className={secondaryButton} onClick={() => { void copy(); }}>Copy all</button></div>
        </div>
        <div className="overflow-x-auto"><table className="w-full text-left text-sm">
          <thead className="text-xs text-slate-500"><tr><th scope="col" className="py-2 font-medium">Category</th><th scope="col" className="py-2 text-right font-medium">Amount</th></tr></thead>
          <tbody>{categories.map((category) => <tr key={category.id} className="border-t border-slate-200"><th scope="row" className="py-2 font-normal">{category.path}</th><td className="whitespace-nowrap py-2 text-right tabular-nums">{money(category.amountCents)}</td></tr>)}</tbody>
          <tfoot><tr className="border-t border-b border-slate-200"><th scope="row" className="py-2 font-normal">Total</th><td className="whitespace-nowrap py-2 text-right font-semibold tabular-nums">{money(totalCents)}</td></tr></tfoot>
        </table></div>
        <p className="mt-4 text-xs text-slate-500">Zero-amount categories are hidden</p>
      </section>
      {payment ? <RecordedPayment payment={payment} /> : paymentOpen && <PaymentForm
        card={card} runId={run.id} options={paymentOptions} totalCents={totalCents} inLedgerRange={inLedgerRange} lineCount={categories.length}
        onCancel={() => setPaymentOpen(false)} onRecorded={() => { setPaymentOpen(false); router.refresh(); }}
      />}
    </div>
    <div className="mt-4 flex flex-wrap gap-3">
      <Link href={`/cards/${encodeURIComponent(card.id)}/categorize`} className={secondaryButton}>Back to categorize</Link>
      {run.step !== "Done" && <button type="button" className={secondaryButton} disabled={pending} onClick={() => { void markEntered(); }}>Mark entered in Goodbudget</button>}
      <button type="button" className={primaryButton} disabled={payment !== null} aria-expanded={payment ? undefined : paymentOpen} onClick={() => setPaymentOpen(true)}>{payment ? "Payment recorded" : "Record payment"}</button>
    </div>
  </main>;
}

function PaymentForm({ card, runId, options, totalCents, inLedgerRange, lineCount, onCancel, onRecorded }: {
  card: Props["card"]; runId: string; options: Props["paymentOptions"]; totalCents: Props["totalCents"]; inLedgerRange: boolean; lineCount: number;
  onCancel: () => void; onRecorded: () => void;
}) {
  const [accountId, setAccountId] = useState(options.defaultAccountId ?? "");
  const [date, setDate] = useState(() => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "America/Chicago" }).format(new Date()));
  const [tagId, setTagId] = useState(options.defaultTagId ?? "");
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const unavailable = options.accounts.length === 0 ? "Add a checking or savings account in Settings before recording a payment."
    : totalCents <= 0 ? "A payment requires a positive split total."
    : !inLedgerRange ? "A split amount is outside the supported ledger range." : undefined;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current || unavailable || !accountId || !date) return;
    saving.current = true; setPending(true); setError(undefined);
    try {
      const result = await submitRecordPayment(card.id, runId, { accountId, date, tagId: tagId || null });
      if ("error" in result) setError(result.error);
      else onRecorded();
    } catch (error) {
      if (isRedirectError(error)) throw error;
      setError("Unable to record this payment. Please try again.");
    } finally { saving.current = false; setPending(false); }
  }

  return <section aria-labelledby="record-payment-heading" className="rounded-lg border border-slate-200 bg-white p-6">
    <h2 id="record-payment-heading" className="text-xl font-semibold">Record payment</h2>
    <p className="my-4 text-sm text-slate-500">Adds one expense to the paying account, with a split line for each category on the left.</p>
    {unavailable && <p role="status" className="mb-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{unavailable}</p>}
    <form onSubmit={event => { void submit(event); }} className="space-y-4">
      <fieldset disabled={pending || Boolean(unavailable)} className="space-y-4">
        <label className="block text-sm font-medium">Paying account
          <select className={fieldStyle} required value={accountId} onChange={event => setAccountId(event.target.value)}>
            <option value="">Choose an account</option>
            {options.accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
          </select>
          <span className="mt-2 block text-xs font-normal text-slate-500">{options.defaultAccountId ? `${card.name}’s default. A change here applies to this payment only.` : "Choose a paying account for this payment."}</span>
        </label>
        <label className="block text-sm font-medium">Date
          <input type="date" className={fieldStyle} required value={date} onChange={event => setDate(event.target.value)} />
        </label>
        <label className="block text-sm font-medium">Tag
          <select className={fieldStyle} value={tagId} onChange={event => setTagId(event.target.value)}>
            <option value="">No tag</option>
            {options.tags.map(tag => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
          </select>
          <span className="mt-2 block text-xs font-normal text-slate-500">{options.defaultTagId && `From ${card.name}. `}Each line still counts toward its category’s envelope.</span>
        </label>
      </fieldset>
      <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-2 border-t border-slate-200 pt-3 text-sm">
        <dt className="text-slate-500">Payee</dt><dd>{card.name} payment</dd>
        <dt className="text-slate-500">Amount</dt><dd>{money(totalCents)}</dd>
        <dt className="text-slate-500">Lines</dt><dd>{lineCount} {lineCount === 1 ? "category" : "categories"}, as in the split</dd>
      </dl>
      {error && <p role="alert" className={alertStyle}>{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={primaryButton} type="submit" disabled={pending || Boolean(unavailable) || !accountId || !date}>{pending ? "Recording…" : `Record ${money(totalCents)}`}</button>
        <button className={secondaryButton} type="button" disabled={pending} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  </section>;
}

function RecordedPayment({ payment }: { payment: NonNullable<Props["payment"]> }) {
  const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${payment.date}T00:00:00Z`));
  const recordedAt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" }).format(payment.recordedAt);
  const recordedTime = new Intl.DateTimeFormat("en-US", { timeStyle: "short", timeZone: "America/Chicago" }).format(payment.recordedAt);
  return <section aria-labelledby="recorded-payment-heading" className="rounded-lg border border-green-200 bg-green-50 p-6">
    <div className="flex flex-wrap items-center gap-2">
      <h2 id="recorded-payment-heading" className="text-xl font-semibold">Payment recorded</h2>
      <span className="rounded border border-green-200 px-2 py-1 text-xs font-medium text-green-800">Recorded</span>
    </div>
    <p className="mt-3 text-sm leading-5 text-slate-600">{money(Math.abs(payment.amountCents))} {payment.amountCents < 0 ? "from" : payment.amountCents > 0 ? "to" : "in"} {payment.accountName} on {date}, with {payment.lineCount} split {payment.lineCount === 1 ? "line" : "lines"}, {payment.tagName ? `tagged ${payment.tagName}` : "no tag"}. Recorded {recordedAt} at {recordedTime}.</p>
    <Link href="/transactions" className="mt-3 block text-sm font-medium text-indigo-700 hover:underline">View in Transactions</Link>
    <p className="mt-3 text-sm leading-5 text-slate-500">To change or remove it, edit or delete it in Transactions. A new upload starts a new run; this payment stays.</p>
  </section>;
}
