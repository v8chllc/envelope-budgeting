import { sql } from "drizzle-orm";
import { addCard, addEnvelope, addFolder, getBudgetTree, getCards } from "../src/server/budget-operations-db";
import { addNote } from "../src/server/category-rules-db";
import { getReconcile, loadRun, markRunDone, setRowEnvelope, setRowOpen } from "../src/server/run-operations-db";
import { getDatabase } from "../src/server/database";
import { getServerConfig } from "../src/server/env";
import { demoDatabaseUrl } from "./demo-database";

function requireSuccess(result: { ok: true } | { error: unknown } | null) {
  if (!result || !("ok" in result)) throw new Error("Demo budget operation failed.");
}

export async function seedDemo() {
  demoDatabaseUrl(getServerConfig().DATABASE_URL);
  await getDatabase().execute(sql`TRUNCATE run_row, run, card, payee_mapping, transaction_note, envelope, folder`);

  for (const name of ["Food", "Home"]) {
    requireSuccess(await addFolder({ name, parentFolderId: null }));
  }
  const { folders } = await getBudgetTree();
  const foodId = folders.find((folder) => folder.name === "Food")!.id;
  const homeId = folders.find((folder) => folder.name === "Home")!.id;
  requireSuccess(await addEnvelope({ name: "Groceries", folderId: foodId }));
  requireSuccess(await addEnvelope({ name: "Dining", folderId: foodId }));
  requireSuccess(await addEnvelope({ name: "Supplies", folderId: homeId }));
  requireSuccess(await addEnvelope({ name: "Travel", folderId: null }));
  const { envelopes } = await getBudgetTree();
  const groceries = envelopes.find((category) => category.name === "Groceries")!.id;
  const dining = envelopes.find((category) => category.name === "Dining")!.id;

  for (const name of ["Demo Upload", "Demo Reconcile", "Demo Categorize", "Demo Done"]) {
    requireSuccess(await addCard({ name, format: "amex" }));
  }
  const cards = await getCards();
  const csv = "Date,Description,Amount\n11/01/2026,Example Market,25.00\n11/02/2026,Example Cafe,15.00";
  for (const name of ["Demo Reconcile", "Demo Categorize", "Demo Done"]) {
    const card = cards.find((item) => item.name === name)!;
    requireSuccess(await loadRun(card.id, csv, 4000));
    if (name === "Demo Reconcile") continue;
    const snapshot = await getReconcile(card.id);
    if (snapshot.kind !== "run") throw new Error("Missing demo run.");
    for (const row of snapshot.rows) {
      requireSuccess(await setRowOpen(card.id, row.id, true));
      if (name === "Demo Done") {
        requireSuccess(await setRowEnvelope(card.id, row.id, row.description === "Example Market" ? groceries : dining, true));
      }
    }
    if (name === "Demo Done") requireSuccess(await markRunDone(card.id, snapshot.run.id));
  }
  requireSuccess(await addNote({ text: "Example Market", amount: "25.00", date: "2026-11-01", envelopeId: groceries }));
  requireSuccess(await addNote({ text: "Example Cafe", amount: "15.00", date: "2026-11-02", envelopeId: dining }));
}
