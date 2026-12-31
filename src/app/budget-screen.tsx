"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { budgetTree, type TreeRow } from "@/lib/budget-tree";
import { money } from "@/lib/run-format";
import { targetStatus } from "@/lib/target-progress";
import type { BudgetView } from "@/server/budget-view-db";
import { primaryButton, badgeStyle } from "./transactions/styles";

const formatter = new Intl.ListFormat("en-US", { style: "long", type: "conjunction" });
const cadenceLabels = { monthly: "Monthly", "semi-monthly": "Semi-monthly", "every-three-months": "Every three months", quarterly: "Quarterly", annual: "Annual", goal: "Goal" };
const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const fullDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
type Category = BudgetView["envelopes"][number];
type Tag = BudgetView["tags"][number];

function dateText(value: string, includeYear: boolean) {
  return (includeYear ? fullDate : shortDate).format(new Date(value + "T00:00:00Z"));
}

function TagBadge({ tag, primary }: { tag: Tag; primary: boolean }) {
  return <span className={badgeStyle + (primary ? " border-indigo-100 bg-indigo-50 text-indigo-700" : " border-gray-200 bg-gray-50 text-gray-600")}>{tag.name}</span>;
}

function AvailableCard({ children, totals, accounts, note, warning, selected = false }: {
  children: React.ReactNode;
  totals: { accountsCents: bigint; envelopesCents: bigint; availableCents: bigint };
  accounts: string; note?: string; warning: string; selected?: boolean;
}) {
  const negative = totals.availableCents < BigInt(0);
  return <section className={`min-w-0 space-y-1 rounded-lg border px-5 py-4 ${negative ? "border-red-200 bg-red-50" : "border-gray-200 bg-white"} ${selected ? "ring-2 ring-indigo-600" : ""}`}>
    <h2 className="flex flex-wrap items-center gap-2 text-sm font-medium text-gray-500">{children}</h2>
    <p className={`text-xl font-semibold tabular-nums ${negative ? "text-red-600" : "text-gray-900"}`}>{money(totals.availableCents)}</p>
    <p className="text-sm text-gray-500">{money(totals.accountsCents)} in {accounts} − {money(totals.envelopesCents)} in envelopes</p>
    {note && <p className="text-sm text-gray-500">{note}</p>}
    {negative && <p className="text-sm text-red-600">{warning}</p>}
  </section>;
}

function percentage(amount: number, target: number) {
  return Math.max(0, Math.min(100, amount / target * 100));
}

function CategoryRow({ category, tags, depth }: { category: Category; tags: Tag[]; depth: number }) {
  const { target, balanceCents, tagIds } = category;
  const due = target?.progress.dueDate;
  const expected = target?.progress.expectedCents ?? null;
  const status = targetStatus(expected, balanceCents);
  return <tr className="border-t border-gray-200">
    <th scope="row" className="px-5 py-3 font-medium" style={{ paddingLeft: 20 + 28 * depth }}>{category.name}</th>
    <td className="py-3 pr-2"><div className="flex flex-wrap items-center gap-1">
      {tags.filter((tag) => tagIds.includes(tag.tagId)).map((tag) => <TagBadge key={tag.tagId} tag={tag} primary={tag === tags[0]} />)}
      {!tagIds.length && <span className="text-gray-500">Untagged</span>}
      {tagIds.length > 1 && <span className="text-xs text-gray-500">{tagIds.length === 2 ? "½ each" : `1/${tagIds.length} each`}</span>}
    </div></td>
    <td className="py-3 pr-2 text-gray-600">{target ? cadenceLabels[target.cadence] : "—"}</td>
    <td className="py-3 pr-2">{due ? <>{dateText(due, target?.cadence === "goal")}{target?.cadence === "goal" && <p className="mt-1 text-xs text-gray-500">Fixed</p>}</> : <span className="text-gray-500">—</span>}</td>
    <td className="py-3 pr-5">
      <p className="font-medium tabular-nums">{money(balanceCents)}{target && <> of {money(target.amountCents)}</>}</p>
      {target && <div aria-hidden="true" className="relative mt-2 h-1.5 w-full max-w-[200px] rounded-full bg-gray-200">
        <div className="h-full rounded-full bg-indigo-600" style={{ width: `${percentage(balanceCents, target.amountCents)}%` }} />
        {expected !== null && <div className={`absolute -top-[5px] h-4 w-0.5 -translate-x-1/2 ${status?.onTrack ? "bg-green-700" : "bg-amber-800"}`} style={{ left: `${percentage(expected, target.amountCents)}%` }} />}
      </div>}
    </td>
    <td className="py-3 pr-5">{target && (expected === null ? <span className="text-gray-400">No due date</span> : <div className="space-y-1">
      <p className="text-xs font-medium text-gray-500">Expected {money(expected)} by today</p>
      <span className={badgeStyle + (status?.onTrack ? " border-green-200 bg-green-50 text-green-700" : " border-amber-200 bg-amber-50 text-amber-800")}>{status?.onTrack ? "On track" : `Behind ${money(status!.behindCents)}`}</span>
    </div>)}</td>
  </tr>;
}

const closedFoldersKey = "budget.closedFolders";

function storedClosedFolders() {
  try {
    return window.localStorage.getItem(closedFoldersKey);
  } catch {
    return null;
  }
}

// The server renders all folders open. The browser snapshot is read after hydration.
function subscribeToStorage(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

function parseClosedFolders(value: string | null): Set<string> {
  try {
    const ids: unknown = JSON.parse(value ?? "[]");
    if (Array.isArray(ids) && ids.every((id) => typeof id === "string")) return new Set(ids);
  } catch {
    // An unreadable preference is equivalent to an absent one.
  }
  return new Set();
}

export function BudgetScreen({ budget }: { budget: BudgetView }) {
  const [selected, setSelected] = useState("");
  const stored = useSyncExternalStore(subscribeToStorage, storedClosedFolders, () => null);
  const [changedFolders, setChangedFolders] = useState<Set<string> | null>(null);
  const closedFolders = changedFolders ?? parseClosedFolders(stored);
  function updateClosedFolders(next: Set<string>) {
    setChangedFolders(next);
    try {
      window.localStorage.setItem(closedFoldersKey, JSON.stringify([...next]));
    } catch {
      // Keep the controls usable when the browser disallows storage.
    }
  }
  function toggleFolder(id: string) {
    const next = new Set(closedFolders);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    updateClosedFolders(next);
  }
  const visible = selected ? budget.envelopes.filter((item) => item.tagIds.includes(selected)) : budget.envelopes;
  const foldersById = new Map(budget.folders.map((folder) => [folder.id, folder]));
  const totals = new Map<string, bigint>();
  const behindCounts = new Map<string, number>();
  for (const category of visible) {
    const behind = targetStatus(category.target?.progress.expectedCents ?? null, category.balanceCents)?.onTrack === false;
    let folderId = category.folderId;
    while (folderId !== null && foldersById.has(folderId)) {
      totals.set(folderId, (totals.get(folderId) ?? BigInt(0)) + BigInt(category.balanceCents));
      if (behind) behindCounts.set(folderId, (behindCounts.get(folderId) ?? 0) + 1);
      folderId = foldersById.get(folderId)!.parentFolderId;
    }
  }
  const folders = selected ? budget.folders.filter((folder) => totals.has(folder.id)) : budget.folders;
  const rows: TreeRow[] = [];
  let closedDepth: number | null = null;
  for (const row of budgetTree(folders, visible)) {
    if (closedDepth !== null && row.depth > closedDepth) continue;
    closedDepth = row.kind === "folder" && closedFolders.has(row.id) ? row.depth : null;
    rows.push(row);
  }
  const categoriesById = new Map(visible.map((item) => [item.id, item]));
  const filteredTag = budget.tags.find((tag) => tag.tagId === selected);
  const untagged = budget.envelopes.filter((item) => !item.tagIds.length);
  const sharedNote = (tag: Tag) => budget.envelopes.filter((item) => item.tagIds.length > 1 && item.tagIds.includes(tag.tagId))
    .map((item) => `${item.name} counts ${item.tagIds.length === 2 ? "half" : `1/${item.tagIds.length}`}.`).join(" ");

  return <main className="mx-auto min-h-[calc(100dvh-53px)] max-w-[90rem] space-y-4 bg-gray-50 px-6 py-8 text-gray-900 lg:px-12">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-3xl font-bold">Budget</h1>
      <p className="mt-1 text-sm text-gray-500">Envelope balances against their targets on {dateText(budget.today, true)}.</p></div>
      <Link href="/fill" className={primaryButton}>Start a fill</Link>
    </header>
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <AvailableCard totals={budget.available} accounts={`${budget.accountCount} ${budget.accountCount === 1 ? "account" : "accounts"}`}
        note={untagged.length ? `Untagged ${formatter.format(untagged.map((item) => `${item.name} (${money(item.balanceCents)})`))} ${untagged.length === 1 ? "counts" : "count"} only here.` : undefined}
        warning="Envelopes hold more than your accounts.">Available · all</AvailableCard>
      {budget.tags.map((tag, index) => <AvailableCard key={tag.tagId} totals={tag} selected={selected === tag.tagId}
        accounts={formatter.format(tag.accountNames) || "0 accounts"} note={sharedNote(tag)}
        warning={`Add money to these accounts or lower a ${tag.name} envelope.`}><TagBadge tag={tag} primary={index === 0} /> Available</AvailableCard>)}
    </div>
    {!budget.envelopes.length ? <section className="rounded-lg border border-gray-200 bg-white py-12 text-center">
      <h2 className="text-xl font-semibold">No envelopes yet</h2>
      <p className="mt-2 text-sm text-gray-500">Add categories in Settings to make envelopes, then give them targets through Claude.</p>
      <Link className={primaryButton + " mt-4 inline-block"} href="/settings/categories">Add categories</Link>
    </section> : <>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label htmlFor="budget-tag" className="font-medium">Tag</label>
        <select id="budget-tag" value={selected} onChange={(event) => setSelected(event.target.value)} className="h-9 w-[180px] rounded-md border border-gray-300 bg-white px-3">
          <option value="">All tags</option>
          {budget.tags.map((tag) => <option key={tag.tagId} value={tag.tagId}>{tag.name}</option>)}
        </select>
        {budget.folders.length > 0 && <div className="flex items-center gap-3">
          <button type="button" className="font-medium text-indigo-700 underline-offset-2 hover:underline" onClick={() => updateClosedFolders(new Set())}>Expand all</button>
          <button type="button" className="font-medium text-indigo-700 underline-offset-2 hover:underline" onClick={() => updateClosedFolders(new Set(budget.folders.map((folder) => folder.id)))}>Collapse all</button>
        </div>}
        <p className="text-gray-500">{filteredTag ? `Showing envelopes tagged ${filteredTag.name}. ${sharedNote(filteredTag)}` : "Envelopes in category order. Folders show their total."}</p>
      </div>
      <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
        <table className="w-full min-w-[1050px] table-fixed text-left text-sm">
          <colgroup><col style={{ width: "22%" }} /><col style={{ width: "16%" }} /><col style={{ width: "13%" }} /><col style={{ width: "10%" }} /><col style={{ width: "20%" }} /><col /></colgroup>
          <thead className="bg-gray-50 text-xs text-gray-500"><tr>{["Envelope", "Tags", "Cadence", "Due", "Balance of target", "Expected by today"].map((heading, index) =>
            <th scope="col" key={heading} className={`py-2.5 font-medium ${index === 0 ? "px-5" : "pr-2"}`}>{heading}</th>)}</tr></thead>
          <tbody>{rows.map((row) => row.kind === "folder" ? <tr key={`folder-${row.id}`} className="border-t border-gray-200 bg-gray-50 font-semibold">
            <th scope="row" className="py-3 pr-2" style={{ paddingLeft: 20 + 28 * row.depth }}><button type="button" aria-expanded={!closedFolders.has(row.id)} onClick={() => toggleFolder(row.id)} className="inline-flex items-center gap-1 text-left underline-offset-2 hover:underline"><span aria-hidden="true">{closedFolders.has(row.id) ? "▸" : "▾"}</span>{row.name}</button></th><td /><td /><td /><td className="py-3 tabular-nums">{money(totals.get(row.id) ?? BigInt(0))}</td><td className="py-3 pr-5">{closedFolders.has(row.id) && behindCounts.has(row.id) && <span className={badgeStyle + " border-amber-200 bg-amber-50 text-amber-800"}>{behindCounts.get(row.id)} behind</span>}</td>
          </tr> : <CategoryRow key={`envelope-${row.id}`} category={categoriesById.get(row.id)!} tags={budget.tags} depth={row.depth} />)}</tbody>
        </table>
        {!rows.length && <p className="p-5 text-sm text-gray-500">No envelopes tagged {filteredTag?.name}.</p>}
      </div>
      <p className="text-xs text-gray-500">The bar is the balance against the target. The tick marks the expected balance today, built up steadily from the start of the cycle to the due date: green when on track, amber when behind. A due date rolls forward by the cadence once it passes; a goal’s stays fixed.</p>
    </>}
  </main>;
}
