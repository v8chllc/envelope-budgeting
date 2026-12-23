import { expect, it } from "vitest";
import { chicagoToday } from "./calendar-date";
import { targetProgress, targetStatus } from "./target-progress";

it("uses Chicago calendar days across midnight UTC", () => {
  expect(chicagoToday(new Date("2026-12-22T04:00:00Z"))).toBe("2026-12-21");
});

it("calculates expected cents and track status for every cadence and rolls recurring dates from their anchor", () => {
  const cases = [
    { cadence: "monthly", dueDate: "2026-12-31", today: "2026-12-21", cycleStart: "2026-11-30", resolved: "2026-12-31", expected: 40645 },
    { cadence: "monthly", dueDate: "2026-01-31", today: "2026-02-14", cycleStart: "2026-01-31", resolved: "2026-02-28", expected: 30000 },
    { cadence: "monthly", dueDate: "2026-01-31", today: "2026-03-01", cycleStart: "2026-02-28", resolved: "2026-03-31", expected: 1935 },
    { cadence: "semi-monthly", dueDate: "2026-01-31", today: "2026-02-05", cycleStart: "2026-01-31", resolved: "2026-02-16", expected: 18750 },
    { cadence: "semi-monthly", dueDate: "2026-02-15", today: "2026-02-28", cycleStart: "2026-02-15", resolved: "2026-02-28", expected: 60000 },
    { cadence: "every-three-months", dueDate: "2026-03-31", today: "2026-04-30", cycleStart: "2026-03-31", resolved: "2026-06-30", expected: 19780 },
    { cadence: "quarterly", dueDate: "2026-03-31", today: "2026-04-30", cycleStart: "2026-03-31", resolved: "2026-06-30", expected: 19780 },
    { cadence: "annual", dueDate: "2024-02-29", today: "2025-02-28", cycleStart: "2024-02-29", resolved: "2025-02-28", expected: 60000 },
    { cadence: "goal", dueDate: "2026-12-31", today: "2026-12-16", cycleStart: "2026-12-01", resolved: "2026-12-31", expected: 30000 },
    { cadence: "goal", dueDate: "2026-12-31", today: "2027-01-01", cycleStart: "2026-12-01", resolved: "2026-12-31", expected: 60000 },
    { cadence: "goal", dueDate: "2026-12-31", today: "2026-11-01", cycleStart: "2026-12-01", resolved: "2026-12-31", expected: 0 },
  ] as const;
  for (const example of cases) {
    const { cadence, dueDate, today, cycleStart, resolved, expected } = example;
    expect(targetProgress({ cadence, dueDate, amountCents: 60000, startDate: cadence === "goal" ? cycleStart : null }, today)).toEqual({
      dueDate: resolved, cycleStart, expectedCents: expected,
    });
    expect(targetStatus(expected, expected)).toEqual({ onTrack: true, behindCents: BigInt(0) });
    expect(targetStatus(expected, expected - 1)).toEqual({ onTrack: false, behindCents: BigInt(1) });
  }
});

it("does not calculate expected cents or status without a due date", () => {
  expect(targetProgress({ cadence: "monthly", dueDate: null, amountCents: 1, startDate: null }, "2026-12-21")).toEqual({
    dueDate: null, cycleStart: null, expectedCents: null,
  });
  expect(targetStatus(null, -20)).toBeNull();
});

it("rounds half cents up exactly and handles the safe integer boundary", () => {
  const target = { cadence: "goal", startDate: "2026-12-01", dueDate: "2026-12-03" } as const;
  expect(targetProgress({ ...target, amountCents: 1 }, "2026-12-02").expectedCents).toBe(1);
  expect(targetProgress({ ...target, amountCents: Number.MAX_SAFE_INTEGER }, "2026-12-02").expectedCents).toBe(4503599627370496);
});
