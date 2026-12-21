"use client";

import { isRedirectError } from "next/dist/client/components/redirect-error";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { submitReset } from "./cards-actions";
import { alertStyle, deleteButton, formStyle, secondaryButton } from "./settings/form-styles";

export function CardResetActions({ cardId, cardName, runId, children }: {
  cardId: string;
  cardName: string;
  runId: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const headingId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [confirmation, setConfirmation] = useState<{ name: string; runId: string }>();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const saving = useRef(false);

  useEffect(() => {
    if (confirmation && dialog.current && !dialog.current.open) {
      dialog.current.showModal();
      cancel.current?.focus();
    }
  }, [confirmation]);

  function dismiss() {
    dialog.current?.close();
    setConfirmation(undefined);
    setFailure(undefined);
    trigger.current?.focus();
  }

  async function reset() {
    if (!confirmation || saving.current) return;
    saving.current = true;
    setPending(true);
    setFailure(undefined);
    try {
      const result = await submitReset(cardId, confirmation.runId);
      if ("ok" in result) dismiss();
      else {
        setFailure("This upload has changed. Cancel and review the current card before trying again.");
        router.refresh();
      }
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
      <button type="button" className="font-medium text-red-700 hover:text-red-900 disabled:opacity-60" ref={trigger} disabled={pending} onClick={() => {
        if (confirmation) return;
        setFailure(undefined);
        setConfirmation({ name: cardName, runId });
      }}>Reset</button>
    </div>
    {confirmation && <dialog ref={dialog} aria-labelledby={headingId}
      className={`${formStyle} fixed m-auto max-h-[calc(100%-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto whitespace-normal text-left backdrop:bg-slate-900/50`}
      onCancel={(event) => {
        event.preventDefault();
        if (!saving.current) dismiss();
      }}>
      <h2 id={headingId} className="text-lg font-semibold">Reset {confirmation.name}?</h2>
      <p className="mt-1 text-slate-600">This will discard the uploaded transactions and all progress for this card.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={deleteButton} disabled={pending} onClick={() => { void reset(); }}>{pending ? "Resetting…" : "Confirm reset"}</button>
        <button ref={cancel} type="button" className={secondaryButton} disabled={pending} onClick={dismiss}>Cancel</button>
      </div>
      {failure && <p role="alert" className={alertStyle}>{failure}</p>}
    </dialog>}
  </>;
}
