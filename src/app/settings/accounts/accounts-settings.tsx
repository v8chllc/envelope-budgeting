"use client";

import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { money } from "@/lib/run-format";
import { parseCents } from "@/lib/transformers/shared";
import { addAccount, deleteAccount, editAccount } from "@/server/ledger-operations";
import { alertStyle, badgeStyle, deleteButton, fieldStyle, primaryButton, secondaryButton } from "../../transactions/styles";

type Account = Pick<NonNullable<Awaited<ReturnType<typeof import("@/server/ledger-operations").getAccounts>>>[number],
  "id" | "name" | "kind" | "tagId" | "minimumBalanceCents">;
type Tag = { id: string; name: string };
const kinds = { checking: "Checking", savings: "Savings", cash: "Cash" };
const columns = "lg:grid-cols-[minmax(0,300fr)_minmax(0,180fr)_minmax(0,200fr)_minmax(0,340fr)_minmax(0,122fr)]";

export function AccountsSettings({ accounts, tags }: { accounts: Account[]; tags: Tag[] }) {
  const router = useRouter();
  const [editor, setEditor] = useState<{ account?: Account } | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const busy = useRef(false);
  const modal = useRef<HTMLDialogElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const heading = useId();
  const selected = editor?.account;
  const tagNames = new Map(tags.map(tag => [tag.id, tag.name]));

  function openEditor(account?: Account) {
    if (busy.current || refreshing) return;
    setEditor({ account });
    setError("");
  }

  function closeEditor() {
    setEditor(null);
    setError("");
  }

  function closeConfirmation() {
    modal.current?.close();
    deleteTrigger.current?.focus();
  }

  async function run(operation: () => ReturnType<typeof addAccount>, deleting = false) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      const result = await operation();
      if (deleting) closeConfirmation();
      if (result && "ok" in result) {
        closeEditor();
        startRefresh(() => router.refresh());
      } else {
        setError(result?.error ?? "Refresh the page and try again.");
      }
    } catch {
      if (deleting) closeConfirmation();
      setError("We couldn't save this change. Try again.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    const form = new FormData(event.currentTarget);
    const minimum = String(form.get("minimum") ?? "").trim();
    const minimumBalanceCents = minimum ? parseCents(minimum) : null;
    if (minimum && (minimumBalanceCents === null || minimumBalanceCents <= 0)) {
      setError("Enter a positive minimum balance in whole cents.");
      return;
    }
    const kind = form.get("kind");
    if (kind !== "checking" && kind !== "savings" && kind !== "cash") {
      setError("Choose an account kind.");
      return;
    }
    const input: Parameters<typeof addAccount>[0] = { name: String(form.get("name") ?? ""), kind, tagId: String(form.get("tag") ?? "") || null, minimumBalanceCents };
    void run(() => selected ? editAccount(selected.id, input) : addAccount(input));
  }

  return <section className="space-y-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-4">
      <p className="text-gray-500">Accounts hold your money. An account can be deleted only when no transaction or card uses it.</p>
      {!editor && <button type="button" className={primaryButton} disabled={pending || refreshing} onClick={() => openEditor()}>Add account</button>}
    </div>
    {refreshing && <p role="status" className="text-gray-500">Refreshing accounts…</p>}
    {editor && <form key={selected?.id ?? "new"} aria-label={selected ? "Edit account" : "Add account"} method="post" onSubmit={submit} className="space-y-4 rounded-lg border border-gray-200 bg-white p-5">
      <h2 className="font-semibold">{selected ? "Edit account" : "Add account"}</h2>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,474fr)_minmax(0,200fr)_minmax(0,200fr)_minmax(0,220fr)]">
        <label className="block font-medium">Name<input name="name" defaultValue={selected?.name ?? ""} className={fieldStyle} disabled={pending} /></label>
        <label className="block font-medium">Type
          <select name="kind" defaultValue={selected?.kind ?? "checking"} className={fieldStyle} disabled={pending}>
            {Object.entries(kinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="block font-medium">Tag
          <select name="tag" defaultValue={selected?.tagId ?? ""} className={fieldStyle} disabled={pending}>
            <option value="">Untagged</option>
            {tags.map(tag => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
          </select>
        </label>
        <label className="block font-medium">Minimum balance (optional)
          <input name="minimum" inputMode="decimal" defaultValue={selected?.minimumBalanceCents == null ? "" : money(selected.minimumBalanceCents).slice(1)} className={fieldStyle} disabled={pending} />
        </label>
      </div>
      <p className="text-gray-500">Accounts warns you when the balance is below the minimum. A minimum doesn’t set money aside or change Available.</p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primaryButton} disabled={pending}>Save</button>
        {selected && <button ref={deleteTrigger} type="button" className={secondaryButton + " text-red-700"} disabled={pending} onClick={() => {
          modal.current?.showModal();
          cancelDelete.current?.focus();
        }}>Delete</button>}
        <button type="button" className={secondaryButton} onClick={closeEditor} disabled={pending}>Cancel</button>
      </div>
      {error && <p role="alert" className={alertStyle}>{error}</p>}
      {selected && <dialog ref={modal} aria-labelledby={heading} className="fixed m-auto w-[calc(100%-2rem)] max-w-md rounded-lg border border-gray-200 bg-white p-5 shadow-lg backdrop:bg-black/50" onCancel={event => {
        event.preventDefault();
        if (!busy.current) closeConfirmation();
      }}>
        <h2 id={heading} className="text-xl font-semibold wrap-anywhere">Delete {selected.name}?</h2>
        <p className="mt-1 text-base text-gray-600">An account can be deleted only when no transaction or card uses it. This can’t be undone.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={deleteButton} disabled={pending} onClick={() => void run(() => deleteAccount(selected.id), true)}>Delete account</button>
          <button type="button" ref={cancelDelete} className={secondaryButton} disabled={pending} onClick={closeConfirmation}>Cancel</button>
        </div>
      </dialog>}
    </form>}
    {accounts.length ? <div role="table" aria-label="Saved accounts" className="overflow-hidden rounded-lg border border-gray-200 bg-white">
      <div role="row" className={`sr-only border-b border-gray-200 bg-gray-50 text-xs font-medium text-gray-500 lg:not-sr-only lg:grid lg:px-5 lg:py-2.5 ${columns}`}>
        {["Account", "Type", "Tag", "Minimum balance", "Actions"].map(label => <div role="columnheader" key={label} className={label === "Actions" ? "sr-only" : ""}>{label}</div>)}
      </div>
      {accounts.map(account => {
        const tagName = account.tagId === null ? null : tagNames.get(account.tagId) ?? null;
        const minimum = account.minimumBalanceCents === null ? null : money(account.minimumBalanceCents);
        return <div role="row" key={account.id} className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1 border-b border-gray-200 px-4 py-3 last:border-b-0 lg:gap-0 lg:px-5 ${columns}`}>
          <div role="cell" className="min-w-0 font-medium wrap-anywhere lg:pr-2">{account.name}</div>
          <div role="cell" className="hidden text-gray-500 lg:block">{kinds[account.kind]}</div>
          <div role="cell" className="hidden min-w-0 wrap-anywhere lg:block lg:pr-2">{tagName ? <span className={badgeStyle + " whitespace-normal wrap-anywhere" + (account.tagId === tags[0]?.id ? " border-indigo-100 bg-indigo-50 text-indigo-700" : " border-gray-200 bg-gray-50 text-gray-600")}>{tagName}</span> : <span className="text-gray-500">Untagged</span>}</div>
          <div role="cell" className="hidden text-gray-500 tabular-nums lg:block">{minimum ?? "—"}</div>
          <div role="cell" className="row-start-2 text-xs text-gray-500 wrap-anywhere lg:hidden">{kinds[account.kind]} · {tagName ?? "Untagged"}{minimum === null ? "" : ` · Minimum ${minimum}`}</div>
          <div role="cell" className="col-start-2 row-span-2 row-start-1 justify-self-start lg:col-start-auto lg:row-span-1 lg:row-start-auto">
            <button type="button" aria-label={`Edit ${account.name}`} className={secondaryButton} disabled={pending || refreshing} onClick={() => openEditor(account)}>Edit</button>
          </div>
        </div>;
      })}
    </div> : <p className="rounded-lg border border-gray-200 bg-white px-5 py-8 text-gray-500">No accounts yet. Add an account above.</p>}
  </section>;
}
