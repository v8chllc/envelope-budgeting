"use client";

import { isRedirectError } from "next/dist/client/components/redirect-error";
import { useRef, useState, type ReactNode } from "react";
import { submitReset } from "./cards-actions";
import { alertStyle, deleteButton, secondaryButton } from "./settings/form-styles";

export function CardResetActions({ cardId, cardName, runId, children }: {
  cardId: string;
  cardName: string;
  runId: string;
  children: ReactNode;
}) {
  const [confirmation, setConfirmation] = useState<{ name: string; runId: string }>();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const saving = useRef(false);

  async function reset() {
    if (!confirmation || saving.current) return;
    saving.current = true;
    setPending(true);
    setFailure(undefined);
    try {
      const result = await submitReset(cardId, confirmation.runId);
      if ("ok" in result) setConfirmation(undefined);
      else setFailure("This upload has changed. Cancel and review the current card before trying again.");
    } catch (error) {
      if (isRedirectError(error)) throw error;
      setFailure("Unable to reset this upload. Please try again.");
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  return <>
    <div className="flex items-center justify-end gap-4">
      {children}
      <button type="button" className="font-medium text-red-700 hover:text-red-900 disabled:opacity-60" disabled={!!confirmation || pending} onClick={() => {
        setFailure(undefined);
        setConfirmation({ name: cardName, runId });
      }}>Reset</button>
    </div>
    {confirmation && <div className="mt-3 max-w-xs whitespace-normal rounded-lg border border-slate-200 p-3 text-left">
      <p className="font-medium">Reset {confirmation.name}?</p>
      <p className="mt-1 text-slate-600">This will discard the uploaded transactions and all progress for this card.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={deleteButton} disabled={pending} onClick={() => { void reset(); }}>{pending ? "Resetting…" : "Confirm reset"}</button>
        <button type="button" className={secondaryButton} disabled={pending} onClick={() => { setConfirmation(undefined); setFailure(undefined); }}>Cancel</button>
      </div>
      {failure && <p role="alert" className={alertStyle}>{failure}</p>}
    </div>}
  </>;
}
