"use client";

import { useEffect, useId, useRef, useState } from "react";
import { money, transactionDate } from "@/lib/run-format";
import { undoBatch } from "@/server/ledger-operations";
import { alertStyle, deleteButton, secondaryButton } from "./styles";
import type { TransactionsProps } from "./transactions-view";

export function BatchPanel({ batch, number, transactions, accounts, refreshing, editedMember, onRefused, onDone }: {
  batch: TransactionsProps["batches"][number];
  number: number;
  transactions: TransactionsProps["transactions"];
  accounts: TransactionsProps["accounts"];
  refreshing: boolean;
  editedMember?: TransactionsProps["batchEdits"][string];
  onRefused: () => void;
  onDone: () => void;
}) {
  const rows = transactions.filter((row) => row.batchId === batch.id);
  const names = accounts.filter((account) => rows.some((row) => row.accountId === account.id || row.otherAccountId === account.id)).map((account) => account.name);
  const net = rows.reduce((sum, row) => sum + (row.kind === "transfer" ? BigInt(0) : BigInt(row.amountCents)), BigInt(0));
  const description = `${rows.length} transactions${names.length ? " in " + names.join(" and ") : ""}`;
  const title = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const busy = useRef(false);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");

  useEffect(() => {
    if (confirming && !modal.current?.open) modal.current?.showModal();
  }, [confirming]);
  function close() {
    modal.current?.close();
    setConfirming(false);
  }
  async function undo() {
    if (!confirming || busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      const result = await undoBatch(batch.id);
      close();
      if (result && "ok" in result) onDone();
      else if (result?.error === "This batch cannot be undone because its transactions have changed." && editedMember) {
        onRefused();
        setFailure(`This batch can’t be undone because a transaction in it was edited: ${editedMember.payee || "Unnamed transaction"}, ${transactionDate(editedMember.date)}. Nothing changed.`);
      } else setFailure((result ? result.error : "This batch is no longer available.") + " Nothing changed.");
    } catch {
      close();
      setFailure("Unable to undo this batch. Please try again.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <section className="space-y-3 rounded-lg border border-gray-200 bg-white px-5 py-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div><h2 className="font-semibold">Batch {number} · {rows[0]?.source === "mcp" ? "MCP import" : "Import batch"}</h2>
        <p className="mt-0.5 text-gray-500">Imported {new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/Chicago" }).format(batch.createdAt)} at {new Intl.DateTimeFormat("en-US", { timeStyle: "short", timeZone: "America/Chicago" }).format(batch.createdAt)} · {description} · net {net > 0 ? "+" : ""}{money(net)}</p>
      </div>
      <button className={secondaryButton} type="button" disabled={pending || refreshing} onClick={() => { setFailure(""); setConfirming(true); }}>Undo batch</button>
    </div>
    {failure ? <p role="alert" className={alertStyle}>{failure}</p> : <p className="text-gray-500">{batch.undoneAt ? "This batch has already been undone." : `Undo removes all ${rows.length} transactions and records the undo in the change log.`}</p>}
    {confirming && <dialog ref={modal} aria-labelledby={title} className="fixed m-auto w-[calc(100%-2rem)] max-w-md rounded-lg border border-gray-200 bg-white p-5 text-sm shadow-lg backdrop:bg-black/50" onCancel={(event) => {
      event.preventDefault();
      if (!busy.current) close();
    }}>
      <h2 id={title} className="text-xl font-semibold">Undo Batch {number}?</h2>
      <p className="mt-1 text-base text-gray-600">This removes the batch’s {rows.length} transactions{names.length ? " from " + names.join(" and ") : ""} and records the undo in the change log.</p>
      <div className="mt-3 flex gap-2">
        <button className={deleteButton} type="button" disabled={pending} onClick={() => void undo()}>Undo batch</button>
        <button className={secondaryButton} type="button" disabled={pending} onClick={close} autoFocus>Cancel</button>
      </div>
    </dialog>}
  </section>;
}
