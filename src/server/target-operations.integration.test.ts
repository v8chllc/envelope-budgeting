import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import * as schema from "../db/schema";
import { deleteEnvelope } from "./budget-operations-db";
import { removeCategoryTarget, setCategoryTarget, type TargetInput } from "./target-operations-db";

vi.mock("server-only", () => ({}));
vi.mock("./database", () => ({ getDatabase: () => database }));
const pool = new Pool({ connectionString: localTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
const database = drizzle(pool, { schema });
const actor = { kind: "mcp", id: "example-key" } as const;
const input: TargetInput = { envelopeId: "category", effectiveDate: "2026-12-01", cadence: "monthly", amountCents: 10000, dueDate: "2026-12-31" };

beforeEach(async () => {
  await pool.query('TRUNCATE "user", "folder", "card" CASCADE');
  await pool.query(`insert into "user" (id, name, email) values
    ('a', 'Example A', 'a@example.invalid'), ('b', 'Example B', 'b@example.invalid');
    insert into envelope (id, name, user_id) values ('category', 'Food', 'a')`);
});
afterAll(async () => { await pool.end(); });

async function revisions() {
  return database.select().from(schema.envelopeTarget).orderBy(schema.envelopeTarget.effectiveDate);
}
async function logs() {
  return database.select().from(schema.changeLog);
}

it("keeps dated revisions, replaces the same date, and removes only the named revision", async () => {
  expect(await setCategoryTarget("a", actor, input)).toEqual({ ok: true });
  expect(await setCategoryTarget("a", actor, { ...input, effectiveDate: "2027-01-01", amountCents: 20000 })).toEqual({ ok: true });
  expect(await setCategoryTarget("a", actor, { ...input, effectiveDate: "2027-01-01", amountCents: 30000 })).toEqual({ ok: true });
  expect((await revisions()).map((row) => row.amountCents)).toEqual([10000, 30000]);
  expect(await removeCategoryTarget("a", actor, "category", "2027-01-01")).toEqual({ ok: true });
  expect((await revisions()).map((row) => row.amountCents)).toEqual([10000]);
  expect(await removeCategoryTarget("a", actor, "category", "2026-12-01")).toEqual({ ok: true });
  expect(await revisions()).toEqual([]);
  expect(await logs()).toHaveLength(5);
  expect(await logs()).toEqual(expect.arrayContaining([expect.objectContaining({
    userId: "a", actorKind: "mcp", actorId: actor.id, entity: "envelope_target",
    before: expect.objectContaining({ amountCents: 20000 }), after: expect.objectContaining({ amountCents: 30000 }),
  })]));
});

it("rejects invalid inputs and foreign category mutations without writes", async () => {
  for (const candidate of [
    { ...input, amountCents: 0 }, { ...input, amountCents: 1.2 }, { ...input, effectiveDate: "2026-02-30" },
    { ...input, dueDate: "2026-13-01" }, { ...input, startDate: "2026-01-01" },
    { ...input, cadence: "goal", startDate: input.dueDate }, { ...input, cadence: "unknown" },
  ]) {
    expect(await setCategoryTarget("a", actor, candidate as TargetInput)).toHaveProperty("error");
  }
  expect(await setCategoryTarget("b", actor, input)).toHaveProperty("error");
  expect(await revisions()).toEqual([]);
  expect(await logs()).toEqual([]);
  await setCategoryTarget("a", actor, input);
  expect(await removeCategoryTarget("b", actor, "category", input.effectiveDate)).toHaveProperty("error");
  expect(await revisions()).toHaveLength(1);
  expect(await logs()).toHaveLength(1);
});

it("preserves the goal start when a goal is revised and permits an explicit new start", async () => {
  await setCategoryTarget("a", actor, { ...input, cadence: "goal", startDate: "2026-11-01" });
  await setCategoryTarget("a", actor, { ...input, cadence: "goal", effectiveDate: "2026-12-02" });
  await setCategoryTarget("a", actor, { ...input, cadence: "goal", effectiveDate: "2026-12-03", startDate: "2026-11-15" });
  expect((await revisions()).map((row) => row.startDate)).toEqual(["2026-11-01", "2026-11-01", "2026-11-15"]);
});

it("deletes and audits targets when deleting their category", async () => {
  await setCategoryTarget("a", actor, input);
  await setCategoryTarget("a", actor, { ...input, effectiveDate: "2026-12-02" });
  expect(await deleteEnvelope("a", "category", actor)).toEqual({ ok: true });
  expect(await revisions()).toEqual([]);
  expect(await database.select().from(schema.envelope)).toEqual([]);
  expect((await logs()).filter((row) => row.entity === "envelope_target" && row.after === null)).toHaveLength(2);
});

it("rolls back target changes and category deletion if audit insertion fails", async () => {
  await setCategoryTarget("a", actor, input);
  await pool.query("alter table change_log add constraint reject_target_test check (actor_id <> 'reject-test')");
  const rejected = { kind: "mcp", id: "reject-test" } as const;
  try {
    await expect(setCategoryTarget("a", rejected, { ...input, amountCents: 1 })).rejects.toThrow();
    await expect(removeCategoryTarget("a", rejected, "category", input.effectiveDate)).rejects.toThrow();
    await expect(deleteEnvelope("a", "category", rejected)).rejects.toThrow();
    expect((await revisions()).map((row) => row.amountCents)).toEqual([10000]);
    expect(await database.select().from(schema.envelope)).toHaveLength(1);
    expect(await logs()).toHaveLength(1);
  } finally {
    await pool.query("alter table change_log drop constraint reject_target_test");
  }
});
