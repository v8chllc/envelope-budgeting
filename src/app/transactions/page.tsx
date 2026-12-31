import { redirect } from "next/navigation";
import { envelopePath } from "@/lib/budget-tree";
import { getPageAccess } from "@/server/page-access";
import { getBudgetTree } from "@/server/budget-operations";
import { getAccounts, getBatches, getTags, getTransactions, getChangeLog } from "@/server/ledger-operations";
import { protectedChange } from "@/server/ledger-operations-db";
import { TopBar } from "../top-bar";
import { TransactionsView } from "./transactions-view";

export default async function TransactionsPage({ searchParams }: { searchParams?: Promise<{ account?: string | string[] }> } = {}) {
  await getPageAccess();
  const [accounts, tags, transactions, batches, tree, changes] = await Promise.all([
    getAccounts(), getTags(), getTransactions(), getBatches(), getBudgetTree(), getChangeLog(),
  ]);
  if (!accounts || !tags || !transactions || !batches || !tree || !changes) redirect("/sign-in");
  const requestedAccount = (await searchParams)?.account;
  const initialAccount = typeof requestedAccount === "string" && accounts.some(account => account.id === requestedAccount) ? requestedAccount : "";
  const categories = tree.envelopes.map((category) => ({ id: category.id, path: envelopePath(category, tree.folders) }));
  const recorded: Record<string, Date> = {};
  const batchEdits: Record<string, { id: string; payee: string; date: string; at: Date }> = {};
  const currentTransactions = new Map(transactions.map((row) => [row.id, row]));
  const blockedBatches = new Set(batches.filter((batch) => batch.undoBlocked).map((batch) => batch.id));
  for (const change of changes) {
    if (change.entity !== "transaction" || !change.after) continue;
    const after = change.after as Parameters<typeof protectedChange>[0];
    if (!change.before && currentTransactions.has(change.entityId)) recorded[change.entityId] = change.at;
    else if (change.before && change.batchId && blockedBatches.has(change.batchId) && !batchEdits[change.batchId] && protectedChange(change.before as typeof after, after)) {
      const current = currentTransactions.get(change.entityId) ?? after;
      batchEdits[change.batchId] = { id: change.entityId, payee: current.payee, date: current.date, at: change.at };
    }
  }
  return <><TopBar transactions /><TransactionsView key={initialAccount} initialAccount={initialAccount} accounts={accounts} tags={tags} transactions={transactions} batches={batches} categories={categories} recorded={recorded} batchEdits={batchEdits} /></>;
}
