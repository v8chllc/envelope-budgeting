"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { createKey } from "./mcp-key-actions";
import { secondaryButton } from "./transactions/styles";

export type CreatedKey = NonNullable<Awaited<ReturnType<typeof createKey>>>;
export type KeyDates = Pick<CreatedKey, "createdAt" | "lastUsedAt">;

export function formatKeyDate(date: Date) {
  const timeZone = "America/Chicago";
  const day = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone }).format(date);
  const time = new Intl.DateTimeFormat("en-US", { timeStyle: "short", timeZone }).format(date);
  return `${day} at ${time}`;
}

function CopyButton({ label, value }: { label: string; value: string }) {
  const [status, setStatus] = useState("");
  return <div className="flex flex-wrap items-center gap-2">
    <button type="button" className={secondaryButton} onClick={async () => {
      try {
        await navigator.clipboard.writeText(value);
        setStatus("Copied");
      } catch {
        setStatus("Unable to copy. Select and copy the text manually.");
      }
    }}>{label}</button>
    <span role="status" className="text-sm text-gray-500">{status}</span>
  </div>;
}

export function ActiveBadge() {
  return <span className="rounded-md border border-green-200 bg-green-50 px-2 py-1 text-xs font-medium text-green-700">Active</span>;
}

/** Recheck server authorization and metadata on a restored document. */
export function useRefreshOnHistoryRestore() {
  const router = useRouter();
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => { if (event.persisted) router.refresh(); };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, [router]);
}

export function KeyReveal({ credential, onDiscard }: { credential: CreatedKey; onDiscard: () => void }) {
  // A browser back/forward cache can restore the previous React tree.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) onDiscard(); };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [onDiscard]);

  const configuration = [
    "claude mcp add --transport http envelope-budgeting \\",
    `    ${credential.origin}/api/mcp \\`,
    `    --header "Authorization: Bearer ${credential.key}"`,
  ].join("\n");

  return <>
    <p role="note" className="w-full rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">This key won’t be shown again. Copy it into Claude Code now, or keep it in your password manager.</p>
    <div className="w-full space-y-2">
      <p className="text-sm font-medium">Your MCP key</p>
      <div className="flex flex-wrap items-start gap-2">
        <code className="min-w-0 flex-1 break-all rounded-md border border-gray-300 bg-gray-50 px-3 py-2 font-sans text-sm font-medium">{credential.key}</code>
        <CopyButton label="Copy key" value={credential.key} />
      </div>
    </div>
    <div className="w-full space-y-2">
      <p className="text-sm font-medium">Claude Code configuration</p>
      <p className="text-sm text-gray-500">Run this in a terminal to add the budget’s MCP server to Claude Code.</p>
      <pre className="whitespace-pre-wrap break-all rounded-md bg-gray-900 p-4 font-sans text-sm leading-6 text-white">{configuration}</pre>
      <CopyButton label="Copy configuration" value={configuration} />
    </div>
  </>;
}
