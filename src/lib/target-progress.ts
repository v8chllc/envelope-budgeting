import type { TargetRevision } from "../server/target-operations-db";

type TargetDefinition = Pick<TargetRevision, "cadence" | "amountCents" | "dueDate" | "startDate">;
const dayMilliseconds = 86400000;

function calendarDay(date: string): number {
  return Date.parse(date + "T00:00:00Z") / dayMilliseconds;
}

function monthIndex(date: string): number {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
}

function monthDay(month: number, day: number): string {
  const year = Math.floor(month / 12);
  const monthOfYear = month % 12;
  const last = new Date(0);
  last.setUTCFullYear(year, monthOfYear + 1, 0);
  last.setUTCHours(0, 0, 0, 0);
  last.setUTCDate(Math.min(day, last.getUTCDate()));
  return last.toISOString().split("T")[0];
}

function recurringCycle(anchor: string, cadence: Exclude<TargetDefinition["cadence"], "goal">, today: string) {
  const anchorMonth = monthIndex(anchor);
  const anchorDay = Number(anchor.slice(8, 10));
  const todayMonth = monthIndex(today);
  if (cadence === "semi-monthly") {
    const otherDay = anchorDay <= 15 ? anchorDay + 15 : anchorDay - 15;
    const first = Math.min(anchorDay, otherDay);
    const second = Math.max(anchorDay, otherDay);
    const month = Math.max(anchorMonth, todayMonth);
    const dates = [
      monthDay(month - 1, second), monthDay(month, first), monthDay(month, second), monthDay(month + 1, first),
    ];
    const threshold = today < anchor ? anchor : today;
    const index = dates.findIndex((date) => calendarDay(date) >= calendarDay(threshold));
    return { dueDate: dates[index], cycleStart: dates[index - 1] };
  }
  const period = cadence === "monthly" ? 1 : cadence === "annual" ? 12 : 3;
  let month = anchorMonth + Math.max(0, Math.floor((todayMonth - anchorMonth) / period)) * period;
  if (monthDay(month, anchorDay) < today) month += period;
  return { dueDate: monthDay(month, anchorDay), cycleStart: monthDay(month - period, anchorDay) };
}

/** The due date and expected cents are derived from the stored target, never persisted. */
export function targetProgress(target: TargetDefinition, today: string) {
  if (target.dueDate === null) return { dueDate: null, cycleStart: null, expectedCents: null };
  const { dueDate, cycleStart } = target.cadence === "goal"
    ? { dueDate: target.dueDate, cycleStart: target.startDate! }
    : recurringCycle(target.dueDate, target.cadence, today);
  const cycleDays = calendarDay(dueDate) - calendarDay(cycleStart);
  const elapsedDays = Math.max(0, Math.min(cycleDays, calendarDay(today) - calendarDay(cycleStart)));
  const numerator = BigInt(target.amountCents) * BigInt(elapsedDays);
  const denominator = BigInt(cycleDays);
  const expectedCents = Number((BigInt(2) * numerator + denominator) / (BigInt(2) * denominator));
  return { dueDate, cycleStart, expectedCents };
}

export function targetStatus(expectedCents: number | null, balanceCents: number) {
  if (expectedCents === null) return null;
  return balanceCents >= expectedCents
    ? { onTrack: true as const, behindCents: BigInt(0) }
    : { onTrack: false as const, behindCents: BigInt(expectedCents) - BigInt(balanceCents) };
}
