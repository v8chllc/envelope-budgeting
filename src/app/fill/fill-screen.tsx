"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useState, type ReactNode } from "react";
import { envelopePath } from "@/lib/budget-tree";
import { validCalendarDate } from "@/lib/calendar-date";
import { effectiveFillTarget, fillProposal, fillShortages, fillTotals } from "@/lib/fill-calculations";
import { money, transactionDate } from "@/lib/run-format";
import { parseCents } from "@/lib/transformers/shared";
import type { FillView } from "@/server/fill-operations-db";
import type { TargetRevision } from "@/server/target-operations-db";
import { saveFillAction } from "@/server/fill-operations";
import { alertStyle, badgeStyle, fieldStyle, primaryButton, secondaryButton } from "../transactions/styles";
import { cadenceLabels, FillTargetEditor } from "./fill-target-editor";

const zero = BigInt(0);
const inputStyle = fieldStyle.replace("mt-2 ", "");
const compactField = inputStyle.replace("w-full ", "");
const longDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const tagStyle = badgeStyle + " border-indigo-100 bg-indigo-50 text-indigo-700";
const softButton = "rounded-md bg-indigo-50 px-3 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-60";

function decimal(cents: bigint) {
  return `${cents / BigInt(100)}.${String(cents % BigInt(100)).padStart(2, "0")}`;
}

function enteredCents(value: string) {
  if (!value.trim()) return 0;
  const cents = parseCents(value);
  return cents !== null && cents >= 0 ? cents : null;
}

function Summary({ label, amount, children, negative = amount < zero }: { label: string; amount: bigint; children?: ReactNode; negative?: boolean }) {
  return <section aria-label={label} className={`space-y-1 rounded-lg border p-5 ${negative ? "border-red-200 bg-red-50" : "border-gray-200 bg-white"}`}>
    <h2 className="text-sm text-gray-500">{label}</h2>
    <p className={`text-xl font-semibold tabular-nums ${negative ? "text-red-600" : ""}`}>{money(amount)}</p>
    <div className={`text-sm ${negative ? "text-red-600" : "text-gray-500"}`}>{children}</div>
  </section>;
}

function TagTotals({ available, tags }: { available: bigint; tags: { tagId: string; name: string; availableCents: bigint }[] }) {
  const untagged = available - tags.reduce((sum, tag) => sum + tag.availableCents, zero);
  return <>{tags.map((tag) => <span key={tag.tagId}>{tag.name} {money(tag.availableCents)} · </span>)}untagged {money(untagged)}</>;
}

export function FillScreen({ view }: { view: FillView }) {
  const router = useRouter();
  const [depositId, setDepositId] = useState("");
  const [name, setName] = useState("");
  const [date, setDate] = useState(view.today);
  const [filter, setFilter] = useState("");
  const [auto, setAuto] = useState<Set<string>>(new Set());
  const [manual, setManual] = useState<Map<string, string>>(new Map());
  const [histories, setHistories] = useState<Map<string, TargetRevision[]>>(new Map());
  const [editing, setEditing] = useState<string | null>(null);
  const [targetPending, setTargetPending] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const deposit = view.deposits.find((row) => row.id === depositId);
  const account = view.accounts.find((row) => row.id === deposit?.accountId);
  const depositTag = view.tags.find((row) => row.tagId === deposit?.tagId);
  const disabled = pending || targetPending;
  const editingTarget = editing !== null;

  const rows = view.envelopes.map((category) => {
    const target = effectiveFillTarget(histories.get(category.id) ?? category.targets, date);
    const proposal = fillProposal(target, category.balanceCents, date, view.fillsPerMonth);
    const amount = manual.get(category.id) ?? (auto.has(category.id) && proposal ? decimal(proposal.amountCents) : "0.00");
    return { category, path: envelopePath(category, view.folders), target, proposal, amount, cents: enteredCents(amount) };
  }).sort((a, b) => a.path.localeCompare(b.path, "en-US"));
  const visible = rows.filter(({ category }) => !filter || category.tagIds.includes(filter));
  const offered = depositTag ? visible.filter(({ category }) => category.tagIds.includes(depositTag.tagId)) : [];
  const rest = visible.filter((row) => !offered.includes(row));
  const amounts = new Map(rows.map(({ category, cents }) => [category.id, BigInt(cents ?? 0)]));
  const totals = fillTotals(view.envelopes, amounts, view.availableCents, view.tags, deposit?.amountCents ?? null);
  const shortages = fillShortages(totals, view.accounts);
  const invalid = rows.some((row) => row.cents === null);
  const count = rows.filter((row) => (row.cents ?? 0) > 0).length;
  const tag = view.tags.find((row) => row.tagId === filter);

  function changeSource(id: string) {
    const selected = view.deposits.find((row) => row.id === id);
    setDepositId(id);
    setName(selected ? `${selected.payee} deposit` : "");
    setDate(selected?.date ?? view.today);
    setFilter("");
    setManual(new Map());
    setAuto(new Set(selected?.tagId ? view.envelopes.filter((row) => row.tagIds.includes(selected.tagId!)).map((row) => row.id) : []));
    setEditing(null);
    setError("");
  }

  function eligible(group: typeof rows) {
    return group.filter(({ category, cents, proposal }) => !manual.has(category.id) && cents === 0 && proposal && proposal.amountCents > zero);
  }
  function applyProposals(group: typeof rows) {
    setAuto((previous) => new Set([...previous, ...eligible(group).map((row) => row.category.id)]));
  }

  async function save() {
    if (invalid || !name.trim() || !validCalendarDate(date) || totals.assignedCents <= zero || totals.availableCents < zero) return;
    setPending(true);
    setError("");
    try {
      const result = await saveFillAction({ name, date, depositId: deposit?.id ?? null,
        lines: rows.filter((row) => (row.cents ?? 0) > 0).map((row) => ({ envelopeId: row.category.id, amountCents: row.cents! })) });
      if (!result || "error" in result) setError(result?.error ?? "Sign in again to save.");
      else { router.push("/"); router.refresh(); }
    } catch { setError("Unable to save fill. Try again."); }
    finally { setPending(false); }
  }

  function groupRows(group: typeof rows, heading: ReactNode, description?: string) {
    if (!group.length) return null;
    const candidates = eligible(group);
    const subtotal = group.reduce((sum, row) => sum + BigInt(row.cents ?? 0), zero);
    const proposals = candidates.reduce((sum, row) => sum + row.proposal!.amountCents, zero);
    return <Fragment>
      <tr className="border-t border-gray-200 bg-gray-50">
        <th colSpan={7} scope="rowgroup" className="px-5 py-2 font-normal">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2"><span className="font-semibold">{heading}</span>{description && <span className="text-gray-500">{description}</span>}</div>
            <div className="flex items-center gap-3"><span className="text-gray-600">Subtotal {money(subtotal)}</span>
              {candidates.length > 0 && <button type="button" disabled={disabled} className={softButton} onClick={() => applyProposals(group)}>Use proposals ({money(proposals)})</button>}
            </div>
          </div>
        </th>
      </tr>
      {group.map(({ category, path, target, proposal, amount, cents }) => {
        const isEditing = editing === category.id;
        return <Fragment key={category.id}>
          <tr className={`border-t border-gray-200 ${isEditing ? "bg-indigo-50" : ""}`}>
            <th scope="row" className="px-5 py-3 font-medium">{path}
              {category.tagIds.length > 1 && <span className="ml-1 text-xs text-gray-500">{view.tags.filter((item) => category.tagIds.includes(item.tagId)).map((item) => item.name).join(" + ")}</span>}
              {!category.tagIds.length && <span className="ml-1 text-xs text-gray-500">Untagged</span>}
            </th>
            <td className="py-3 pr-2 text-gray-600">{target ? cadenceLabels[target.cadence] : "—"}{target?.cadence === "goal" && target.dueDate && <>, due {longDate.format(new Date(target.dueDate + "T00:00:00Z"))}</>}</td>
            <td className="py-3 pr-2 tabular-nums">{money(category.balanceCents)}</td>
            <td className="py-3 pr-2 tabular-nums">{target ? money(target.amountCents) : "—"}{" "}
              <button type="button" disabled={disabled || editingTarget || !validCalendarDate(date)} aria-label={`Edit target for ${category.name}`} className="font-medium text-indigo-600 disabled:text-gray-500" onClick={() => setEditing(category.id)}>{isEditing ? "Editing" : "Edit"}</button>
            </td>
            <td className="py-3 pr-2 tabular-nums">{proposal ? money(proposal.amountCents) : "—"}
              <p className="mt-1 text-xs text-gray-500">{proposal?.explanation ?? (target?.cadence === "goal" ? "Goal without a due date" : "No target")}</p></td>
            <td className="py-3 pr-3"><input aria-label={`Amount for ${category.name}`} inputMode="decimal" className={inputStyle + (cents === null || (totals.availableCents < zero && manual.has(category.id) && cents > 0) ? " border-red-500" : "")} aria-invalid={cents === null || undefined} disabled={disabled}
              value={amount} onChange={(event) => { const value = event.target.value; setManual((previous) => new Map(previous).set(category.id, value)); }} /></td>
            <td className={`py-3 pr-5 tabular-nums ${cents === 0 ? "text-gray-500" : ""}`}>{cents === null ? "—" : money(BigInt(category.balanceCents) + BigInt(cents))}</td>
          </tr>
          {isEditing && <tr><td colSpan={7}><FillTargetEditor key={category.id + date} envelopeId={category.id} target={target} date={date} balanceCents={category.balanceCents} fillsPerMonth={view.fillsPerMonth}
            onPending={setTargetPending} onCancel={() => setEditing(null)} onSaved={(revision) => {
              setHistories((previous) => new Map(previous).set(category.id, [...(previous.get(category.id) ?? category.targets).filter((item) => item.effectiveDate !== revision.effectiveDate), revision]));
              if (!manual.has(category.id)) setAuto((previous) => new Set([...previous, category.id]));
              setEditing(null);
            }} /></td></tr>}
        </Fragment>;
      })}
    </Fragment>;
  }

  return <main className="mx-auto min-h-[calc(100dvh-53px)] max-w-[90rem] space-y-4 bg-gray-50 px-6 py-8 text-gray-900 lg:px-12">
    <header><p className="text-sm text-gray-500"><Link href="/" className="hover:text-indigo-600">Budget</Link> › Fill</p>
      <h1 className="mt-1 text-3xl font-bold">New fill</h1>
      <p className="mt-1 text-sm text-gray-500">Proposals give each envelope its cadence share at {view.fillsPerMonth} fills per month, capped at its target. Change any amount or target before you save.</p>
    </header>
    <div className="grid items-end gap-4 rounded-lg border border-gray-200 bg-white p-5 lg:grid-cols-[2fr_1fr_160px]">
      <div className="min-w-0">
        <label htmlFor="fill-source" className="text-sm font-medium">Started from</label>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className={deposit ? tagStyle : badgeStyle + " border-gray-200 bg-gray-50 text-gray-600"}>{deposit ? "Deposit" : "By hand"}</span>
          <select id="fill-source" className={compactField + " min-w-0 flex-1"} value={depositId} onChange={(event) => changeSource(event.target.value)} disabled={disabled || editingTarget}>
            <option value="">No deposit — Assigns money already in Available</option>
            {view.deposits.map((row) => <option key={row.id} value={row.id}>{money(row.amountCents)} from {row.payee} into {view.accounts.find((item) => item.id === row.accountId)?.name}, {transactionDate(row.date)}</option>)}
          </select>
          {depositTag && <span className={tagStyle}>{depositTag.name}</span>}
        </div>
      </div>
      <label className="text-sm font-medium">Name<input className={fieldStyle} value={name} onChange={(event) => setName(event.target.value)} disabled={disabled} /></label>
      <label className="text-sm font-medium">Date<input type="date" className={fieldStyle} value={date} onChange={(event) => { setDate(event.target.value); setEditing(null); }} disabled={disabled || editingTarget} /></label>
    </div>
    <div aria-live="polite" className={`grid gap-4 sm:grid-cols-2 ${deposit ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
      {deposit ? <Summary label="Deposit" amount={BigInt(deposit.amountCents)}>{deposit.payee} into {account?.name}</Summary>
        : <Summary label="Available now" amount={BigInt(view.availableCents)}><TagTotals available={BigInt(view.availableCents)} tags={view.tags.map((item) => ({ ...item, availableCents: BigInt(item.availableCents) }))} /></Summary>}
      <Summary label="Assigned" amount={totals.assignedCents}>{count} {count === 1 ? "envelope" : "envelopes"}</Summary>
      {totals.depositLeftCents !== null && <Summary label="Left from deposit" amount={totals.depositLeftCents}>{totals.depositLeftCents < zero ? "More than the deposit; the rest comes from Available." : "Stays in Available."}</Summary>}
      <Summary label="Available after fill" amount={totals.availableCents}><TagTotals available={totals.availableCents} tags={totals.tags} /></Summary>
    </div>
    {totals.availableCents < zero && <p role="alert" className={alertStyle}>Assigned is {money(-totals.availableCents)} more than you have in Available. Lower an amount to save this fill.</p>}
    {shortages.map((shortage) => <p key={shortage.tagId} role="status" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
      {shortage.name} is {money(shortage.amountCents)} short{shortage.transfer ? <>: transfer {money(shortage.amountCents)} from {shortage.transfer.from} to {shortage.transfer.to}</> : ""}. A tag can go short without blocking the fill.
    </p>)}
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <label htmlFor="fill-tag" className="font-medium">Tag</label>
      <select id="fill-tag" value={filter} disabled={disabled || editingTarget} onChange={(event) => setFilter(event.target.value)} className={compactField + " w-44"}>
        <option value="">All tags</option>{view.tags.map((item) => <option key={item.tagId} value={item.tagId}>{item.name}</option>)}
      </select>
      <p className="text-gray-500">{editingTarget ? "Save or cancel the target edit before changing the filter." : tag ? `Showing envelopes tagged ${tag.name}. Clear the filter to fill other envelopes.` : depositTag ? `${depositTag.name} envelopes come first because the deposit went to ${account?.name}.` : "Showing all envelopes."}</p>
    </div>
    <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
      <table className="w-full min-w-[1050px] table-fixed text-left text-sm">
        <colgroup>{[25, 13, 9, 14, 14, 13, 12].map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>
        <thead className="bg-gray-50 text-xs text-gray-500"><tr>{["Envelope", "Cadence", "Balance", "Target", "Proposed", "Amount", "After fill"].map((label, index) => <th key={label} scope="col" className={`py-2.5 font-medium ${index === 0 ? "px-5" : ""}`}>{label}</th>)}</tr></thead>
        <tbody>
          {depositTag && groupRows(offered, <><span className={tagStyle}>{depositTag.name}</span> Offered first: the deposit went to a {depositTag.name} account</>)}
          {groupRows(rest, depositTag ? "Other envelopes" : tag ? <><span className={tagStyle}>{tag.name}</span> Envelopes tagged {tag.name}</> : "Envelopes",
            depositTag ? "Add amounts to assign money to other envelopes." : undefined)}
        </tbody>
      </table>
      {!visible.length && <p className="p-5 text-sm text-gray-500">No envelopes to fill.</p>}
    </div>
    {invalid && <p role="alert" className={alertStyle}>Enter nonnegative amounts in whole cents within the supported range.</p>}
    {error && <p role="alert" className={alertStyle}>{error}</p>}
    <footer className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex gap-2"><button type="button" className={primaryButton} onClick={save}
        disabled={disabled || !!editing || invalid || !name.trim() || !validCalendarDate(date) || totals.assignedCents <= zero || totals.availableCents < zero}>Save fill</button>
        <Link className={secondaryButton} href="/">Cancel</Link></div>
      <p className="text-sm text-gray-500">Fills per month: {view.fillsPerMonth}. Change it in <Link href="/settings/budget" className="hover:text-indigo-600">Settings</Link>.</p>
    </footer>
  </main>;
}
