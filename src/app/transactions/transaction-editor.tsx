"use client";

import { useRef, useState, type FormEvent } from "react";
import { money, balanceText } from "@/lib/run-format";
import { parseCents } from "@/lib/transformers/shared";
import { deleteTransaction, editTransaction } from "@/server/ledger-operations";
import { alertStyle, fieldStyle, primaryButton, secondaryButton } from "./styles";
import type { Transaction, TransactionsProps } from "./transactions-view";

// Textareas normalize CRLF and CR to LF. Keep the exact saved value when
// the user has left the displayed text unchanged.
function editedText(value: FormDataEntryValue | null, original: string) {
  const text = String(value);
  return text.replace(/\r\n?/g, "\n") === original.replace(/\r\n?/g, "\n") ? original : text;
}

type DraftLine = { key: number; envelopeId: string; amount: string };

export function TransactionEditor({ transaction, accounts, tags, categories, source, onDone, onCancel }: {
  transaction: Transaction;
  accounts: TransactionsProps["accounts"];
  tags: TransactionsProps["tags"];
  categories: TransactionsProps["categories"];
  source: React.ReactNode;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState(transaction.kind);
  const [account, setAccount] = useState(transaction.accountId);
  const [otherAccount, setOtherAccount] = useState(transaction.otherAccountId ?? "");
  const [tag, setTag] = useState(transaction.tagId ?? "");
  const [amount, setAmount] = useState(balanceText(transaction.amountCents));
  const [lines, setLines] = useState<DraftLine[]>(transaction.lines.map((line, key) => ({
    key, envelopeId: line.envelopeId ?? "", amount: balanceText(line.amountCents),
  })));
  const nextKey = useRef(lines.length);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const cents = parseCents(amount);
  const lineAmounts = lines.map((line) => parseCents(line.amount));
  const lineTotal = lineAmounts.every((value) => value !== null)
    ? lineAmounts.reduce<bigint>((sum, value) => sum + BigInt(value!), BigInt(0)) : null;

  const mismatch = cents !== null && lineTotal !== null && lineTotal !== BigInt(cents);
  const tagNames = new Map(tags.map((tag) => [tag.id, tag.name]));
  const primary = accounts.find((item) => item.id === account);
  const secondary = accounts.find((item) => item.id === otherAccount);
  const fromAccount = cents !== null && cents > 0 ? secondary : primary;
  const toAccount = cents !== null && cents > 0 ? primary : secondary;
  function describeTag(tagId: string | null | undefined) {
    if (!tagId) return "untagged accounts";
    const name = tagNames.get(tagId);
    return name === undefined ? "an unknown tag" : `tag “${name}”`;
  }
  const fromTag = describeTag(fromAccount?.tagId);
  const toTag = describeTag(toAccount?.tagId);
  const sameDirection = cents !== null && lineTotal !== null && (lineTotal === BigInt(0) || Math.sign(cents) === (lineTotal < BigInt(0) ? -1 : 1));
  const magnitude = (value: bigint) => value < BigInt(0) ? -value : value;
  const displayTotal = lineTotal === null ? "" : money(sameDirection ? magnitude(lineTotal) : lineTotal);
  const displayAmount = cents === null ? "" : money(Math.abs(cents));

  function updateLine(key: number, patch: Partial<DraftLine>) {
    setLines((rows) => rows.map((line) => line.key === key ? { ...line, ...patch } : line));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    if (cents === null || (kind !== "transfer" && lineAmounts.some((value) => value === null))) {
      setFailure("Enter valid decimal amounts, such as -12.50. Nothing was saved.");
      return;
    }
    const form = new FormData(event.currentTarget);
    busy.current = true;
    setPending(true);
    setFailure("");
    try {
      const result = await editTransaction(transaction.id, {
        kind, accountId: account, otherAccountId: kind === "transfer" ? otherAccount || null : null,
        date: String(form.get("date")), payee: editedText(form.get("payee"), transaction.payee), amountCents: cents,
        tagId: String(form.get("tag")) || null, cleared: form.has("cleared"), notes: editedText(form.get("notes"), transaction.notes),
        lines: kind === "transfer" ? [] : lines.map((line, index) => ({
          envelopeId: line.envelopeId || null, amountCents: lineAmounts[index]!,
        })),
      });
      if (result && "ok" in result) onDone();
      else if (result?.error === "Transaction lines must sum to the amount." && mismatch) {
        setFailure(`The lines add up to ${displayTotal}, not the amount ${sameDirection ? displayAmount : money(cents)}. Nothing was saved.`);
      } else setFailure((result ? result.error : "The transaction, account or tag is no longer available.") + " Nothing was saved.");
    } catch {
      setFailure("Unable to update the transaction. Please try again.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  async function remove() {
    if (!confirmDelete || busy.current) return;
    busy.current = true;
    setPending(true);
    setFailure("");
    try {
      const result = await deleteTransaction(transaction.id);
      if (result && "ok" in result) onDone();
      else setFailure((result ? result.error : "The transaction is no longer available.") + " Nothing changed.");
    } catch {
      setFailure("Unable to delete the transaction. Please try again.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <form onSubmit={save} aria-label="Edit transaction" className="space-y-4 rounded-lg border border-gray-200 bg-white p-5 text-sm font-medium">
    <div className="flex flex-wrap items-center gap-2"><h2 className="font-semibold">Edit transaction</h2>{source}</div>
    <fieldset disabled={pending} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-[200px_160px_150px_minmax(0,1fr)_140px]">
        <label>Account<select className={fieldStyle} value={account} onChange={(event) => setAccount(event.target.value)}>{accounts.map((value) => <option key={value.id} value={value.id}>{value.name}</option>)}</select></label>
        <label>Kind<select className={fieldStyle} value={kind} onChange={(event) => setKind(event.target.value as Transaction["kind"])}>
          {(["expense", "income", "transfer", "adjustment"] as const).map((value) => <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)}</option>)}
        </select></label>
        <label>Date<input className={fieldStyle} type="date" name="date" defaultValue={transaction.date} required /></label>
        <label>Payee<textarea rows={1} className={fieldStyle} name="payee" defaultValue={transaction.payee} /></label>
        <label>Amount<input className={fieldStyle} inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
      </div>
      <div className="grid items-start gap-4 sm:grid-cols-[200px_auto_minmax(0,1fr)]">
        <label>Tag<select className={fieldStyle} name="tag" value={tag} onChange={(event) => setTag(event.target.value)}>
          <option value="">{kind === "transfer" ? "Each account’s own" : "No tag"}</option>{tags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
        </select><span className="mt-2 block text-xs text-gray-500">{kind === "transfer" && fromAccount && toAccount ? `Out of ${fromTag}, into ${toTag}.` : <>{primary?.tagId === tag && tag && `From ${primary.name}. `}Change it for this transaction only.</>}</span></label>
        <label className="flex flex-col gap-2">Status<span className="flex items-center gap-2 py-2 font-normal"><input aria-label="Cleared" type="checkbox" name="cleared" defaultChecked={transaction.cleared} className="size-4 accent-indigo-600" />Cleared</span></label>
        <label>Notes<textarea rows={1} className={fieldStyle} name="notes" defaultValue={transaction.notes} /></label>
      </div>
      {kind === "transfer" ? <div className="flex flex-wrap items-end gap-4">
        <label className="w-60">{cents !== null && cents > 0 ? "From account" : "To account"}<select className={fieldStyle} value={otherAccount} onChange={(event) => setOtherAccount(event.target.value)}>
          <option value="">Choose an account</option>{accounts.filter((value) => value.id !== account).map((value) => <option key={value.id} value={value.id}>{value.name}</option>)}
        </select></label>
        <p className="min-w-60 flex-1 pb-2 font-normal text-gray-600">A transfer has no split lines. {fromAccount && toAccount && cents !== null && <>It moves {displayAmount} from {fromAccount.name} to {toAccount.name} and leaves envelopes unchanged. {fromAccount.tagId !== toAccount.tagId && <>It also moves {displayAmount} of Available from {fromTag} to {toTag}.</>}</>}</p>
      </div> : <section aria-label="Split lines">
        <h3>Split lines</h3>
        {lines.map((line, index) => <div key={line.key} className="mt-2 flex flex-wrap items-center gap-3">
          <select aria-label={`Line ${index + 1} category`} className={fieldStyle + " !mt-0 max-w-[420px]"} value={line.envelopeId} onChange={(event) => updateLine(line.key, { envelopeId: event.target.value })}>
            <option value="">Available</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.path}</option>)}
          </select>
          <input aria-label={`Line ${index + 1} amount`} className={fieldStyle + " !mt-0 max-w-[140px]" + (mismatch ? " border-red-700" : "")} inputMode="decimal" value={line.amount} onChange={(event) => updateLine(line.key, { amount: event.target.value })} />
          <button type="button" className="text-red-700" onClick={() => setLines((rows) => rows.filter((row) => row.key !== line.key))}>Remove</button>
        </div>)}
        <div className="mt-2 flex flex-wrap gap-4 font-normal">
          <button type="button" className="text-indigo-700" onClick={() => setLines((rows) => [...rows, { key: nextKey.current++, envelopeId: "", amount: "0.00" }])}>Add line</button>
          {lineTotal !== null && <span className={cents !== null && lineTotal === BigInt(cents) ? "text-gray-500" : "text-red-700"}>Lines total {displayTotal}{cents !== null && (mismatch ? `, ${money(magnitude(lineTotal - BigInt(cents)))} ${sameDirection ? magnitude(lineTotal) < magnitude(BigInt(cents)) ? "short of the amount" : "over the amount" : "difference from the amount"}.` : ", matches the amount.")}</span>}
        </div>
        <p className="mt-2 text-xs text-gray-500">A line with no category counts toward Available. Enter signed amounts.</p>
      </section>}
      <div className="flex flex-wrap items-center gap-2">
        {confirmDelete ? <>
          <span>Delete this transaction?</span>
          <button type="button" className={secondaryButton} onClick={() => void remove()}>Confirm delete</button>
          <button type="button" className={secondaryButton} onClick={() => setConfirmDelete(false)}>Keep transaction</button>
        </> : <>
          <button type="submit" className={primaryButton}>Save</button>
          <button type="button" className={secondaryButton} onClick={() => setConfirmDelete(true)}>Delete</button>
          <button type="button" className={secondaryButton} onClick={onCancel}>Cancel</button>
        </>}
      </div>
    </fieldset>
    {failure && <p role="alert" className={alertStyle + " font-normal"}>{failure}</p>}
  </form>;
}
