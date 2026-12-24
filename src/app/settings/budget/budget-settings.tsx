"use client";

import { useState, type FormEvent } from "react";
import { saveFillsPerMonthAction } from "@/server/fill-operations";
import { alertStyle, fieldStyle, primaryButton } from "../../transactions/styles";

export function BudgetSettings({ fillsPerMonth }: { fillsPerMonth: number }) {
  const [value, setValue] = useState(String(fillsPerMonth));
  const [saved, setSaved] = useState(fillsPerMonth);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setSuccess(false);
    const number = Number(value);
    if (!/^\d+$/.test(value.trim()) || !Number.isSafeInteger(number) || number < 1) {
      setError("Enter a whole number of fills per month, at least 1.");
      return;
    }
    setPending(true);
    try {
      const result = await saveFillsPerMonthAction(number);
      if (!result || "error" in result) setError(result?.error ?? "Sign in again to save.");
      else { setSaved(number); setSuccess(true); }
    } catch { setError("Unable to save fills per month. Try again."); }
    finally { setPending(false); }
  }
  return <form onSubmit={submit} className="space-y-4 rounded-lg border border-gray-200 bg-white p-5">
    <h2 className="text-sm font-semibold">Fills</h2>
    <label htmlFor="fills-per-month" className="block text-sm font-medium">Fills per month
      <input id="fills-per-month" type="text" inputMode="numeric" disabled={pending} className={fieldStyle + " max-w-40"} value={value}
        onChange={(event) => { setValue(event.target.value); setSuccess(false); setError(""); }} />
    </label>
    <p className="text-sm text-gray-500">Fill proposals use this. With {saved} fills a month, a monthly target gets target ÷ {saved} each fill, a quarterly one target ÷ {BigInt(saved) * BigInt(3)} and an annual one target ÷ {BigInt(saved) * BigInt(12)}. A goal with a due date spreads what it still needs over the fills left: fills per month × months left, rounded down.</p>
    {error && <p role="alert" className={alertStyle}>{error}</p>}
    {success && <p role="status" className="text-sm text-green-700">Saved.</p>}
    <button type="submit" disabled={pending} className={primaryButton}>Save</button>
  </form>;
}
