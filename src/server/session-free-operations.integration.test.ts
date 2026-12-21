import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { localTestDatabaseUrl } from "../../tests/support/local-test-db";
import * as schema from "../db/schema";

vi.mock("server-only", () => ({}));
vi.mock("./database", () => ({ getDatabase: () => database }));

import { addCard, addEnvelope, getBudgetTree, getCards } from "./budget-operations-db";
import { getCardsHome, getReconcile, loadRun, markRunDone, setRowsEnvelope, setRowOpen } from "./run-operations-db";

const pool = new Pool({ connectionString: localTestDatabaseUrl(process.env.TEST_DATABASE_URL) });
const database = drizzle(pool, { schema });

beforeEach(async () => {
  await pool.query('TRUNCATE "envelope", "folder", "card" CASCADE');
});
afterAll(async () => { await pool.end(); });

it("takes a synthetic card from upload to Done without a session", async () => {
  expect(await addEnvelope({ name: "Example category", folderId: null })).toEqual({ ok: true });
  expect(await addCard({ name: "Example Amex", format: "amex" })).toEqual({ ok: true });
  const [category] = (await getBudgetTree()).envelopes;
  const [card] = await getCards();

  const csv = "Date,Description,Amount\n11/01/2026,Example shop,12.50\n11/02/2026,Example refund,-2.50";
  expect(await loadRun(card.id, csv, 1000)).toEqual({ ok: true });
  expect((await getCardsHome()).find((item) => item.id === card.id)?.run?.step).toBe("Reconcile");

  const reconcile = await getReconcile(card.id);
  expect(reconcile.kind).toBe("run");
  if (reconcile.kind !== "run") throw new Error("Card has no run");
  expect(reconcile.rows).toHaveLength(2);
  for (const row of reconcile.rows) {
    expect(await setRowOpen(card.id, row.id, true)).toEqual({ ok: true });
  }
  expect((await getCardsHome()).find((item) => item.id === card.id)?.run?.step).toBe("Categorize");

  expect(await setRowsEnvelope(card.id, reconcile.rows.map((row) => row.id), category.id)).toEqual({ ok: true });
  expect((await getCardsHome()).find((item) => item.id === card.id)?.run?.step).toBe("Split ready");

  expect(await markRunDone(card.id, reconcile.run.id)).toEqual({ ok: true });
  expect((await getCardsHome()).find((item) => item.id === card.id)?.run?.step).toBe("Done");
});
