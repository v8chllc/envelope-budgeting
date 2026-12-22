import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { user } from "../src/db/auth-schema";
import { addCard, addEnvelope, addFolder, getBudgetTree, getCards } from "../src/server/budget-operations-db";
import { addNote } from "../src/server/category-rules-db";
import { getReconcile, loadRun, markRunDone, setRowEnvelope, setRowOpen } from "../src/server/run-operations-db";
import { writeLedger } from "../src/server/ledger-write";
import { getServerConfig } from "../src/server/env";
import { demoDatabaseUrl } from "./demo-database";

function requireSuccess(result: { ok: true } | { error: unknown } | null) {
  if (!result || !("ok" in result)) throw new Error("Demo budget operation failed.");
}

export async function seedDemo() {
  const config = getServerConfig();
  demoDatabaseUrl(config.DATABASE_URL);
  const [email] = config.AUTH_EMAIL_ALLOWLIST;
  if (config.AUTH_EMAIL_ALLOWLIST.size !== 1 || !email?.endsWith(".invalid")) {
    throw new Error("Demo seed requires one synthetic allowlisted address.");
  }
  const userId = await writeLedger(async (tx) => {
    // The existing demo covers card runs only. Refuse to remove any ledger
    // references or defaults while replacing those fixtures.
    const result = await tx.execute<{ used: boolean }>(sql`
      select exists(select 1 from category_tag)
        or exists(select 1 from transaction_line where envelope_id is not null)
        or exists(select 1 from card where default_account_id is not null or default_tag_id is not null)
        as used
    `);
    if (result.rows[0].used) throw new Error("Demo seed cannot replace categories or cards used by the ledger.");
    await tx.insert(user).values({ id: randomUUID(), name: "Demo owner", email }).onConflictDoNothing({ target: user.email });
    const [owner] = await tx.select({ id: user.id }).from(user).where(eq(user.email, email));
    // Delete categories so restrictive ledger FKs remain a safety backstop.
    await tx.execute(sql`delete from run_row; delete from run; delete from card; delete from payee_mapping; delete from transaction_note; delete from envelope; delete from folder`);
    return owner.id;
  });

  for (const name of ["Food", "Home"]) {
    requireSuccess(await addFolder(userId, { name, parentFolderId: null }));
  }
  const { folders } = await getBudgetTree();
  const foodId = folders.find((folder) => folder.name === "Food")!.id;
  const homeId = folders.find((folder) => folder.name === "Home")!.id;
  requireSuccess(await addEnvelope(userId, { name: "Groceries", folderId: foodId }));
  requireSuccess(await addEnvelope(userId, { name: "Dining", folderId: foodId }));
  requireSuccess(await addEnvelope(userId, { name: "Supplies", folderId: homeId }));
  requireSuccess(await addEnvelope(userId, { name: "Travel", folderId: null }));
  const { envelopes } = await getBudgetTree();
  const groceries = envelopes.find((category) => category.name === "Groceries")!.id;
  const dining = envelopes.find((category) => category.name === "Dining")!.id;

  for (const name of ["Demo Upload", "Demo Reconcile", "Demo Categorize", "Demo Done"]) {
    requireSuccess(await addCard(userId, { name, format: "amex" }));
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
        requireSuccess(await setRowEnvelope(userId, card.id, row.id, row.description === "Example Market" ? groceries : dining, true));
      }
    }
    if (name === "Demo Done") requireSuccess(await markRunDone(card.id, snapshot.run.id));
  }
  requireSuccess(await addNote(userId, { text: "Example Market", amount: "25.00", date: "2026-11-01", envelopeId: groceries }));
  requireSuccess(await addNote(userId, { text: "Example Cafe", amount: "15.00", date: "2026-11-02", envelopeId: dining }));
}
