"use client";

import { useRef, useState } from "react";
import { createKey } from "../mcp-key-actions";
import { ActiveBadge, formatKeyDate, KeyReveal, useRefreshOnHistoryRestore, type CreatedKey, type KeyDates } from "../mcp-key-reveal";
import { alertStyle, primaryButton } from "../transactions/styles";

export function Onboarding() {
  useRefreshOnHistoryRestore();
  const [credential, setCredential] = useState<CreatedKey>();
  const [dates, setDates] = useState<KeyDates>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const saving = useRef(false);

  async function create() {
    if (saving.current) return;
    saving.current = true;
    setPending(true);
    setError("");
    try {
      const result = await createKey();
      if (!result) {
        window.location.replace("/");
        return;
      }
      setCredential(result);
    } catch {
      setError("Unable to create your key. Please try again.");
    } finally {
      setPending(false);
      saving.current = false;
    }
  }

  function discard() {
    if (credential) {
      setDates({ createdAt: credential.createdAt, lastUsedAt: credential.lastUsedAt });
      setCredential(undefined);
    }
  }

  return <main className="mx-auto w-full max-w-[720px] px-5 py-16 text-gray-900">
    <p className="mb-4 text-sm font-medium text-gray-500">Set up Envelope Budgeting</p>
    <section className="flex flex-col items-start gap-4 rounded-lg border border-gray-200 bg-white p-8 shadow-xs">
      {credential ? <>
        <h1 className="text-xl font-semibold">Copy your key now</h1>
        <KeyReveal credential={credential} onDiscard={discard} />
        <button type="button" className={primaryButton} onClick={discard}>I’ve saved my key</button>
      </> : dates ? <>
        <div className="flex flex-wrap items-center gap-2"><h1 className="text-xl font-semibold">Your key is ready</h1><ActiveBadge /></div>
        <p className="text-sm text-gray-600">Created {formatKeyDate(dates.createdAt)}. Not used yet. Once Claude Code has the configuration, ask it to read your budget to check the connection.</p>
        {/* A fresh document discards the keyless App Router history payload. */}
        <button type="button" className={primaryButton} onClick={() => window.location.assign(new URL("/", window.location.origin))}>Go to Budget</button>
        <p className="text-sm text-gray-500">Replace the key any time in Settings › Claude.</p>
      </> : <>
        <h1 className="text-xl font-semibold">Connect Claude to your budget</h1>
        <p className="text-sm text-gray-600">Claude reads your budget through the app’s MCP server, signed in with a key. Create the key to finish setting up.</p>
        <p className="text-sm text-gray-500">There is one key at a time. You can replace it later in Settings › Claude.</p>
        <button type="button" className={primaryButton} disabled={pending} onClick={create}>{pending ? "Creating…" : "Create key"}</button>
      </>}
      {error && <p role="alert" className={alertStyle}>{error}</p>}
    </section>
    {!credential && !dates && <p className="mt-4 text-xs font-medium text-gray-500">The app opens once a key exists.</p>}
  </main>;
}
