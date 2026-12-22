import { redirect } from "next/navigation";
import { envelopePath } from "@/lib/budget-tree";
import { getCurrentSession } from "@/server/session";
import { getBudgetTree } from "@/server/budget-operations";
import { getAccounts, getBatches, getTags, getTransactions } from "@/server/ledger-operations";
import { TopBar } from "../top-bar";
import { TransactionsView } from "./transactions-view";

export default async function TransactionsPage() {
  if (!await getCurrentSession()) redirect("/sign-in");
  const [accounts, tags, transactions, batches, tree] = await Promise.all([
    getAccounts(), getTags(), getTransactions(), getBatches(), getBudgetTree(),
  ]);
  if (!accounts || !tags || !transactions || !batches || !tree) redirect("/sign-in");
  const categories = tree.envelopes.map((category) => ({ id: category.id, path: envelopePath(category, tree.folders) }));
  return <><TopBar transactions /><TransactionsView accounts={accounts} tags={tags} transactions={transactions} batches={batches} categories={categories} /></>;
}
