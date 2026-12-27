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
const userId = "session-free-owner";
const database = drizzle(pool, { schema });

beforeEach(async () => {
  await pool.query('TRUNCATE "envelope", "folder", "card" CASCADE');
  await pool.query('insert into "user" (id, name, email) values ($1, $2, $3) on conflict do nothing', [userId, "Synthetic", "session-free@example.invalid"]);
});
afterAll(async () => { await pool.end(); });

it("takes a synthetic card from upload to Done without a session", async () => {
  expect(await addEnvelope(userId, { name: "Example category", folderId: null })).toEqual({ ok: true, id: expect.any(String) });
  expect(await addCard(userId, { name: "Example Amex", format: "amex" })).toEqual({ ok: true });
  const [category] = (await getBudgetTree(userId)).envelopes;
  const [card] = await getCards(userId);

  const csv = "Date,Description,Amount\n11/01/2026,Example shop,12.50\n11/02/2026,Example refund,-2.50";
  expect(await loadRun(userId, card.id, csv, 1000)).toEqual({ ok: true });
  expect((await getCardsHome(userId)).find((item) => item.id === card.id)?.run?.step).toBe("Reconcile");

  const reconcile = await getReconcile(userId, card.id);
  expect(reconcile.kind).toBe("run");
  if (reconcile.kind !== "run") throw new Error("Card has no run");
  expect(reconcile.rows).toHaveLength(2);
  for (const row of reconcile.rows) {
    expect(await setRowOpen(userId, card.id, row.id, true)).toEqual({ ok: true });
  }
  expect((await getCardsHome(userId)).find((item) => item.id === card.id)?.run?.step).toBe("Categorize");

  expect(await setRowsEnvelope(userId, card.id, reconcile.rows.map((row) => row.id), category.id)).toEqual({ ok: true });
  expect((await getCardsHome(userId)).find((item) => item.id === card.id)?.run?.step).toBe("Split ready");

  expect(await markRunDone(userId, card.id, reconcile.run.id)).toEqual({ ok: true });
  expect((await getCardsHome(userId)).find((item) => item.id === card.id)?.run?.step).toBe("Done");
});
