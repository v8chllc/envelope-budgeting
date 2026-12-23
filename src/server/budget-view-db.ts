import "server-only";
import { chicagoToday } from "../lib/calendar-date";
import { readOwnedBudgetTree } from "./budget-operations-db";
import { readBalanceDetails, readLedger } from "./ledger-operations-db";
import { readCategoryTargets } from "./target-operations-db";

export async function getBudgetView(userId: string, today = chicagoToday()) {
  return readLedger(async (tx) => {
    const tree = await readOwnedBudgetTree(tx, userId);
    const details = await readBalanceDetails(tx, userId);
    const targets = await readCategoryTargets(tx, userId, today);
    const balances = new Map(details.balances.categories.map((item) => [item.envelopeId, item.balanceCents]));
    const effective = new Map(targets.map((item) => [item.envelopeId, item.target]));
    const envelopes = tree.envelopes.map((item) => ({
      ...item,
      balanceCents: balances.get(item.id)!,
      tagIds: details.tagsByEnvelope.get(item.id)!,
      target: effective.get(item.id) ?? null,
    }));
    return {
      today,
      accountCount: details.accounts.length,
      folders: tree.folders,
      envelopes,
      available: {
        ...details.overall,
        untaggedCategories: envelopes.filter((item) => item.tagIds.length === 0).map((item) => item.name),
      },
      tags: details.tags.map((item) => ({
        ...item,
        accountNames: details.accounts.filter((account) => account.tagId === item.tagId).map((account) => account.name),
        sharedCategories: envelopes.filter((category) => category.tagIds.length > 1 && category.tagIds.includes(item.tagId)).map((category) => category.name),
      })),
    };
  });
}

export type BudgetView = Awaited<ReturnType<typeof getBudgetView>>;
