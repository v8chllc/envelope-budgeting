"use client";

import { useState } from "react";
import type { TargetRevision, TargetCadence } from "@/server/target-operations-db";
import { saveFillTargetAction } from "@/server/fill-operations";
import { parseCents } from "@/lib/transformers/shared";
import { balanceText, money } from "@/lib/run-format";
import { fillProposal } from "@/lib/fill-calculations";
import { validCalendarDate } from "@/lib/calendar-date";
import { alertStyle, fieldStyle, primaryButton, secondaryButton } from "../transactions/styles";

export const cadenceLabels: Record<TargetCadence, string> = {
  monthly: "Monthly", "semi-monthly": "Semi-monthly", "every-three-months": "Every three months",
  quarterly: "Quarterly", annual: "Annual", goal: "Goal",
};

export function FillTargetEditor({ envelopeId, target, date, balanceCents, fillsPerMonth, onSaved, onCancel, onPending }: {
  envelopeId: string; target: TargetRevision | null; date: string; balanceCents: number; fillsPerMonth: number;
  onSaved: (target: TargetRevision) => void; onCancel: () => void; onPending: (pending: boolean) => void;
}) {
  const [amount, setAmount] = useState(target ? balanceText(target.amountCents) : "");
  const [cadence, setCadence] = useState<TargetCadence>(target?.cadence ?? "monthly");
  const [dueDate, setDueDate] = useState(target?.dueDate ?? "");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const cents = parseCents(amount);
  const valid = cents !== null && cents > 0 && validCalendarDate(date) && (!dueDate || validCalendarDate(dueDate));
  const preview = valid ? fillProposal({ amountCents: cents, cadence, dueDate: dueDate || null }, balanceCents, date, fillsPerMonth) : null;

  async function save() {
    setError("");
    if (!valid) { setError("Enter a positive target and valid dates."); return; }
    setPending(true);
    onPending(true);
    try {
      const result = await saveFillTargetAction({
        envelopeId, effectiveDate: date, amountCents: cents, cadence, dueDate: dueDate || null,
        ...(cadence === "goal" ? { startDate: target?.startDate ?? date } : {}),
      });
      if (!result || !("target" in result) || !result.target) setError(result?.error ?? "Sign in again to save.");
      else onSaved(result.target);
    } catch { setError("Unable to save target. Try again."); }
    finally { setPending(false); onPending(false); }
  }
  return <div className="space-y-2 bg-indigo-50 px-5 py-3">
    <div className="flex flex-wrap items-end gap-3">
      <label className="text-sm font-medium">Target<input aria-label="Target" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} disabled={pending} className={fieldStyle + " w-36"} /></label>
      <label className="text-sm font-medium">Cadence<select aria-label="Cadence" value={cadence} onChange={(event) => setCadence(event.target.value as TargetCadence)} disabled={pending} className={fieldStyle + " w-44"}>
        {Object.entries(cadenceLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label className="text-sm font-medium">Due date<input type="date" aria-label="Due date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} disabled={pending} className={fieldStyle + " w-40"} /></label>
      <button type="button" className={primaryButton} disabled={pending} onClick={save}>Save target</button>
      <button type="button" className={secondaryButton} disabled={pending} onClick={onCancel}>Cancel</button>
    </div>
    <p className="text-sm text-gray-600">Saving sets the target from {date}; earlier dates keep their targets. {preview && <>The proposal becomes {money(preview.amountCents)} ({preview.explanation}), and the amount follows unless you changed it.</>}</p>
    {error && <p role="alert" className={alertStyle}>{error}</p>}
  </div>;
}
