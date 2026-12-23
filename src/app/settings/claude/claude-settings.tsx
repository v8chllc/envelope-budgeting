"use client";

import { useId, useRef, useState } from "react";
import { replaceKey } from "../../mcp-key-actions";
import { ActiveBadge, formatKeyDate, KeyReveal, type CreatedKey, type KeyDates } from "../../mcp-key-reveal";
import { alertStyle, primaryButton, secondaryButton } from "../../transactions/styles";

export function ClaudeSettings({ initialDates }: { initialDates: KeyDates }) {
  const [credential, setCredential] = useState<CreatedKey>();
  const [dates, setDates] = useState(initialDates);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const saving = useRef(false);
  const heading = useId();

  function dismiss() {
    dialog.current?.close();
    setError("");
    trigger.current?.focus();
  }

  async function replace() {
    if (saving.current) return;
    saving.current = true;
    setPending(true);
    setError("");
    try {
      const result = await replaceKey();
      if (!result) {
        window.location.replace("/onboarding");
        return;
      }
      setDates({ createdAt: result.createdAt, lastUsedAt: result.lastUsedAt });
      dismiss();
      setCredential(result);
    } catch {
      setError("Unable to replace your key. Please try again.");
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  return <section className="flex flex-col gap-4 rounded-lg border border-gray-200 bg-white p-5 text-sm text-gray-900">
    {credential ? <>
      <p role="status" className="rounded-md border border-green-200 bg-green-50 px-3 py-2 text-green-700">Key replaced {formatKeyDate(dates.createdAt)}. The old key no longer works.</p>
      <h2 className="font-semibold">Copy your new key now</h2>
      <KeyReveal credential={credential} onDiscard={() => setCredential(undefined)} />
      <div><button type="button" className={primaryButton} onClick={() => setCredential(undefined)}>Done</button></div>
    </> : <>
      <div className="flex items-center gap-2"><h2 className="font-semibold">MCP key</h2><ActiveBadge /></div>
      <dl className="grid grid-cols-[120px_1fr] gap-4">
        <dt className="text-gray-500">Key</dt><dd className="font-medium">••••••••</dd>
        <dt className="text-gray-500">Created</dt><dd className="font-medium">{formatKeyDate(dates.createdAt)}</dd>
        <dt className="text-gray-500">Last used</dt><dd className="font-medium">{dates.lastUsedAt ? formatKeyDate(dates.lastUsedAt) : "Not used yet"}</dd>
      </dl>
      <p className="text-gray-500">Claude Code signs in to the MCP server with this key. Replacing it creates a new key, and the old one stops working at once.</p>
      <div><button ref={trigger} type="button" className={secondaryButton} onClick={() => {
        dialog.current?.showModal();
        cancel.current?.focus();
      }}>Replace key</button></div>
      <dialog ref={dialog} aria-labelledby={heading} className="fixed m-auto w-[calc(100%-2rem)] max-w-md rounded-lg border border-gray-200 bg-white p-5 shadow-lg backdrop:bg-gray-900/50" onCancel={(event) => {
        event.preventDefault();
        if (!saving.current) dismiss();
      }}>
        <h2 id={heading} className="text-xl font-semibold">Replace your MCP key?</h2>
        <p className="mt-1 text-gray-600">The current key stops working right away. Claude Code and anything else using it will need the new key, which is shown once.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={secondaryButton} disabled={pending} onClick={replace}>{pending ? "Replacing…" : "Replace key"}</button>
          <button ref={cancel} type="button" className={secondaryButton} disabled={pending} onClick={dismiss}>Cancel</button>
        </div>
        {error && <p role="alert" className={alertStyle}>{error}</p>}
      </dialog>
    </>}
  </section>;
}
