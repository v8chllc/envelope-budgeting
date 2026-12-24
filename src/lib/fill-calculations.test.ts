import { expect, it } from "vitest";
import { effectiveFillTarget, fillProposal, fillShortages, fillTotals } from "./fill-calculations";

const target = { amountCents: 12001, dueDate: null };
const date = "2026-12-21";

it("uses each cadence and rounds every proposal up in cents", () => {
  const cases = [
    ["monthly", 6001], ["semi-monthly", 12001], ["quarterly", 2001], ["every-three-months", 2001], ["annual", 501],
  ] as const;
  for (const [cadence, expected] of cases) {
    expect(fillProposal({ ...target, cadence }, 0, date, 2)?.amountCents).toBe(BigInt(expected));
  }
  expect(fillProposal({ ...target, cadence: "monthly" }, 11500, date, 2)).toEqual({ amountCents: BigInt(501), explanation: "Capped at target" });
  for (const balance of [12001, 13000]) {
    expect(fillProposal({ ...target, cadence: "monthly" }, balance, date, 2)?.amountCents).toBe(BigInt(0));
  }
  expect(fillProposal(null, 0, date, 2)).toBeNull();
  expect(fillProposal({ ...target, cadence: "goal", dueDate: "2027-02-15" }, 0, "", 2)).toBeNull();
  expect(fillProposal({ ...target, cadence: "goal" }, 0, date, 2)).toBeNull();
});

it("uses whole months and exact remaining-day fractions for goals, including month-end anchors", () => {
  const goal = { ...target, cadence: "goal" as const, dueDate: "2027-02-15" };
  // Dec 21 to Jan 21 is one month; Jan 21 to Feb 15 is 25/31 month.
  expect(fillProposal(goal, 1000, date, 2)).toEqual({ amountCents: BigInt(3667), explanation: "Still needed ÷ 3" });
  expect(fillProposal({ ...goal, dueDate: "2026-12-31" }, 1000, date, 2)).toEqual({ amountCents: BigInt(11001), explanation: "Whole amount still needed" });
  expect(fillProposal({ ...goal, dueDate: "2026-12-20" }, 1000, date, 2)?.amountCents).toBe(BigInt(11001));
  expect(fillProposal({ ...goal, dueDate: "2028-02-29" }, 1001, "2028-01-31", 2)?.amountCents).toBe(BigInt(5500));
  // Two whole anchored months end March 31, with 15 of the next 30 days remaining.
  expect(fillProposal({ ...goal, dueDate: "2028-04-15" }, 1001, "2028-01-31", 2)?.amountCents).toBe(BigInt(2200));
  expect(fillProposal({ ...goal, dueDate: "2028-02-29" }, 12001, "2028-01-31", 2)?.amountCents).toBe(BigInt(0));
});

it("uses the effective target on the fill date and exact cents at the safe integer boundary", () => {
  const initial = { envelopeId: "category", effectiveDate: "2026-12-01", amountCents: 1000, cadence: "monthly" as const, dueDate: null, startDate: null };
  const revision = { ...initial, effectiveDate: "2027-01-01", amountCents: 2000 };
  expect(effectiveFillTarget([revision, initial], date)).toEqual(initial);
  expect(effectiveFillTarget([revision, initial], revision.effectiveDate)).toEqual(revision);
  expect(effectiveFillTarget([initial], "2026-11-30")).toBeNull();
  expect(fillProposal({ ...target, cadence: "monthly", amountCents: Number.MAX_SAFE_INTEGER }, 0, date, 2)?.amountCents).toBe(BigInt(4503599627370496));
  expect(fillProposal({ ...target, cadence: "annual", amountCents: Number.MAX_SAFE_INTEGER }, 0, date, Number.MAX_SAFE_INTEGER)?.amountCents).toBe(BigInt(1));
});

const categories = [
  { id: "shared", balanceCents: -1, tagIds: ["home", "work"] },
  { id: "hidden", balanceCents: 1, tagIds: ["work"] },
  { id: "untagged", balanceCents: 0, tagIds: [] },
];
const tags = [
  { tagId: "home", name: "Home", availableCents: 1000 },
  { tagId: "work", name: "Work", availableCents: 4 },
];

it("includes hidden and untagged rows and calculates per-tag deltas from signed aggregate splits", () => {
  const amounts = new Map([["shared", BigInt(3)], ["hidden", BigInt(5)], ["untagged", BigInt(2)]]);
  const result = fillTotals(categories, amounts, 1200, tags, 20);
  // Shared -1 => [-1,0], +2 => [1,1]; difference [2,1].
  expect(result).toEqual({ assignedCents: BigInt(10), depositLeftCents: BigInt(10), availableCents: BigInt(1190),
    tags: [{ ...tags[0], availableCents: BigInt(998) }, { ...tags[1], availableCents: BigInt(-2) }] });
  const positive = fillTotals([{ id: "shared", balanceCents: 1, tagIds: ["home", "work"] }], new Map([["shared", BigInt(1)]]), 1200, tags, null);
  expect(positive.tags.map((tag) => tag.availableCents)).toEqual([BigInt(1000), BigInt(3)]);
  expect(positive.depositLeftCents).toBeNull();
});

it("names the shortfall and eligible transfer from the tag with most Available, and otherwise only the shortfall", () => {
  const totals = fillTotals(categories, new Map([["hidden", BigInt(6)]]), 1200, tags, null);
  const accounts = [
    { id: "cash", name: "Wallet", kind: "cash" as const, tagId: "home" },
    { id: "source", name: "Home checking", kind: "checking" as const, tagId: "home" },
    { id: "destination", name: "Work saving", kind: "savings" as const, tagId: "work" },
  ];
  expect(fillShortages(totals, accounts)).toEqual([{ tagId: "work", name: "Work", amountCents: BigInt(2), transfer: { from: "Home checking", to: "Work saving" } }]);
  expect(fillShortages(totals, [accounts[0], accounts[2]])).toEqual([{ tagId: "work", name: "Work", amountCents: BigInt(2), transfer: null }]);
  expect(fillShortages(totals, accounts.slice(0, 2))[0].transfer).toBeNull();
  expect(fillShortages({ ...totals, availableCents: BigInt(-1) }, accounts)).toEqual(fillShortages(totals, accounts));
});
