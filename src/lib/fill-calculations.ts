import type { TargetRevision } from "../server/target-operations-db";
import { validCalendarDate } from "./calendar-date";
import { splitCents } from "./split-cents";

type TargetDefinition = Pick<TargetRevision, "amountCents" | "cadence" | "dueDate">;
const zero = BigInt(0);
const one = BigInt(1);
const dayMilliseconds = 86400000;

/** Latest revision effective on the draft date, regardless of input order. */
export function effectiveFillTarget(history: TargetRevision[], date: string): TargetRevision | null {
  let effective: TargetRevision | null = null;
  for (const revision of history) {
    if (revision.effectiveDate <= date && (!effective || revision.effectiveDate > effective.effectiveDate)) effective = revision;
  }
  return effective;
}

function goalFillsLeft(date: string, dueDate: string, fillsPerMonth: number): bigint {
  if (dueDate <= date) return zero;
  const start = new Date(date + "T00:00:00Z");
  const due = new Date(dueDate + "T00:00:00Z");
  const anchorDay = start.getUTCDate();
  const monthAnchor = (offset: number) => {
    const last = new Date(0);
    last.setUTCFullYear(start.getUTCFullYear(), start.getUTCMonth() + offset + 1, 0);
    last.setUTCDate(Math.min(anchorDay, last.getUTCDate()));
    return last.valueOf();
  };
  let wholeMonths = (due.getUTCFullYear() - start.getUTCFullYear()) * 12 + due.getUTCMonth() - start.getUTCMonth();
  if (monthAnchor(wholeMonths) > due.valueOf()) wholeMonths--;
  const remainingDays = BigInt((due.valueOf() - monthAnchor(wholeMonths)) / dayMilliseconds);
  const nextMonthDays = BigInt((monthAnchor(wholeMonths + 1) - monthAnchor(wholeMonths)) / dayMilliseconds);
  const monthsNumerator = BigInt(wholeMonths) * nextMonthDays + remainingDays;
  return BigInt(fillsPerMonth) * monthsNumerator / nextMonthDays;
}

export function fillProposal(target: TargetDefinition | null, balanceCents: number, date: string, fillsPerMonth: number) {
  if (!target || !validCalendarDate(date)) return null;
  if (target.cadence === "goal" && target.dueDate === null) return null;
  const targetCents = BigInt(target.amountCents);
  const remaining = targetCents - BigInt(balanceCents);
  if (remaining <= zero) return { amountCents: zero, explanation: "At target" };

  let numerator = targetCents;
  let divisor = BigInt(fillsPerMonth);
  let explanation: string;
  switch (target.cadence) {
    case "goal":
      numerator = remaining;
      divisor = goalFillsLeft(date, target.dueDate!, fillsPerMonth);
      if (divisor < one) return { amountCents: remaining, explanation: "Whole amount still needed" };
      explanation = `Still needed ÷ ${divisor}`;
      break;
    case "semi-monthly":
      divisor = one;
      explanation = "Full target";
      break;
    default:
      if (target.cadence === "annual") divisor *= BigInt(12);
      if (target.cadence === "quarterly" || target.cadence === "every-three-months") divisor *= BigInt(3);
      explanation = `Target ÷ ${divisor}`;
  }
  // Ceiling division preserves the final cent, then the balance caps the proposal.
  const proposed = (numerator + divisor - one) / divisor;
  return proposed > remaining
    ? { amountCents: remaining, explanation: "Capped at target" }
    : { amountCents: proposed, explanation };
}

type FillCategory = { id: string; balanceCents: number; tagIds: string[] };
type FillTag = { tagId: string; name: string; availableCents: number };
type FillAccount = { id: string; name: string; tagId: string | null; kind: "checking" | "savings" | "cash" };

export function fillTotals(
  categories: FillCategory[],
  amounts: ReadonlyMap<string, bigint>,
  availableCents: number,
  tags: FillTag[],
  depositCents: number | null,
) {
  let assignedCents = zero;
  const byTag = new Map(tags.map((tag) => [tag.tagId, BigInt(tag.availableCents)]));
  for (const category of categories) {
    const amount = amounts.get(category.id) ?? zero;
    assignedCents += amount;
    const before = splitCents(BigInt(category.balanceCents), category.tagIds.length);
    const after = splitCents(BigInt(category.balanceCents) + amount, category.tagIds.length);
    category.tagIds.forEach((tagId, index) => {
      byTag.set(tagId, byTag.get(tagId)! - (after[index] - before[index]));
    });
  }
  return {
    assignedCents,
    depositLeftCents: depositCents === null ? null : BigInt(depositCents) - assignedCents,
    availableCents: BigInt(availableCents) - assignedCents,
    tags: tags.map((tag) => ({ ...tag, availableCents: byTag.get(tag.tagId)! })),
  };
}

/** Suggest the transfer from the tag with most projected Available, if both
 * tags have eligible accounts. A short tag never blocks an otherwise valid fill. */
export function fillShortages(totals: ReturnType<typeof fillTotals>, accounts: FillAccount[]) {
  if (totals.availableCents < zero) return [];
  const mostAvailable = totals.tags.reduce((highest, tag) =>
    tag.availableCents > highest ? tag.availableCents : highest, zero);
  const eligible = accounts.filter((account) => account.kind === "checking" || account.kind === "savings");
  const source = mostAvailable > zero ? eligible.find((account) => totals.tags.some((tag) =>
    tag.tagId === account.tagId && tag.availableCents === mostAvailable)) : undefined;
  return totals.tags.filter((tag) => tag.availableCents < zero).map((tag) => {
    const destination = eligible.find((account) => account.tagId === tag.tagId);
    return {
      tagId: tag.tagId,
      name: tag.name,
      amountCents: -tag.availableCents,
      transfer: source && destination ? { from: source.name, to: destination.name } : null,
    };
  });
}
