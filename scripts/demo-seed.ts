import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { user } from "../src/db/auth-schema";
import { addCard, addEnvelope, addFolder, getBudgetTree, getCards } from "../src/server/budget-operations-db";
import { addNote } from "../src/server/category-rules-db";
import { getReconcile, loadRun, markRunDone, setRowEnvelope, setRowOpen } from "../src/server/run-operations-db";
import { addAccount, addTag, addTransaction, getAccounts, getTags, saveBatch, setCardDefaults, setCategoryTag } from "../src/server/ledger-operations-db";
import { saveFill } from "../src/server/fill-operations-db";
import { setCategoryTarget } from "../src/server/target-operations-db";
import { writeLedger } from "../src/server/ledger-write";
import { createMcpKey, removeMcpKey, replaceMcpKey } from "../src/server/mcp-keys-db";
import { getServerConfig } from "../src/server/env";
import { demoDatabaseUrl } from "./demo-database";

function requireSuccess(result: { ok: true } | { error: unknown } | null) {
  if (!result || !("ok" in result)) throw new Error("Demo budget operation failed.");
}

export async function seedDemo({ withoutKey = false }: { withoutKey?: boolean } = {}) {
  const config = getServerConfig();
  demoDatabaseUrl(config.DATABASE_URL);
  const [email] = config.AUTH_EMAIL_ALLOWLIST;
  if (config.AUTH_EMAIL_ALLOWLIST.size !== 1 || !email?.endsWith(".invalid")) {
    throw new Error("Demo seed requires one synthetic allowlisted address.");
  }
  const userId = await writeLedger(async (tx) => {
    await tx.insert(user).values({ id: randomUUID(), name: "Demo owner", email }).onConflictDoNothing({ target: user.email });
    const [owner] = await tx.select({ id: user.id }).from(user).where(eq(user.email, email));
    // The validated demo database may contain ledger references and append-only
    // logs. Reset every budget table together, without cascading into auth.
    await tx.execute(sql`truncate fill_line, fill, budget_setting, import_preview, change_log, transaction_line, ledger_transaction, import_batch,
      category_tag, run_row, run, card, payee_mapping, transaction_note,
      envelope_target, envelope, folder, budget_account, tag`);
    return owner.id;
  });

  for (const name of ["Food", "Home"]) {
    requireSuccess(await addFolder(userId, { name, parentFolderId: null }));
  }
  const { folders } = await getBudgetTree(userId);
  const foodId = folders.find((folder) => folder.name === "Food")!.id;
  const homeId = folders.find((folder) => folder.name === "Home")!.id;
  requireSuccess(await addEnvelope(userId, { name: "Groceries", folderId: foodId }));
  requireSuccess(await addEnvelope(userId, { name: "Dining", folderId: foodId }));
  requireSuccess(await addEnvelope(userId, { name: "Supplies", folderId: homeId }));
  requireSuccess(await addEnvelope(userId, { name: "Travel", folderId: null }));
  const { envelopes } = await getBudgetTree(userId);
  const groceries = envelopes.find((category) => category.name === "Groceries")!.id;
  const dining = envelopes.find((category) => category.name === "Dining")!.id;
  const supplies = envelopes.find((category) => category.name === "Supplies")!.id;
  const travel = envelopes.find((category) => category.name === "Travel")!.id;

  for (const name of ["Demo Upload", "Demo Reconcile", "Demo Categorize", "Demo Done", "Demo Split"]) {
    requireSuccess(await addCard(userId, { name, format: "amex" }));
  }
  const cards = await getCards(userId);
  const csv = "Date,Description,Amount\n11/01/2026,Example Market,25.00\n11/02/2026,Example Cafe,15.00";
  for (const name of ["Demo Reconcile", "Demo Categorize", "Demo Done", "Demo Split"]) {
    const card = cards.find((item) => item.name === name)!;
    requireSuccess(await loadRun(userId, card.id, csv, 4000));
    if (name === "Demo Reconcile") continue;
    const snapshot = await getReconcile(userId, card.id);
    if (snapshot.kind !== "run") throw new Error("Missing demo run.");
    for (const row of snapshot.rows) {
      requireSuccess(await setRowOpen(userId, card.id, row.id, true));
      if (name === "Demo Done" || name === "Demo Split") {
        requireSuccess(await setRowEnvelope(userId, card.id, row.id, row.description === "Example Market" ? groceries : dining, name === "Demo Done"));
      }
    }
    if (name === "Demo Done") requireSuccess(await markRunDone(userId, card.id, snapshot.run.id));
  }
  requireSuccess(await addNote(userId, { text: "Example Market", amount: "25.00", date: "2026-11-01", envelopeId: groceries }));
  requireSuccess(await addNote(userId, { text: "Example Cafe", amount: "15.00", date: "2026-11-02", envelopeId: dining }));
  await seedLedger(userId, cards, groceries, dining, supplies, travel);
  if (withoutKey) await removeMcpKey(userId);
  else {
    // Reseeding generates a fresh random credential for this synthetic owner.
    // Do not return or print either the credential or its hash.
    const created = await createMcpKey(userId) ?? await replaceMcpKey(userId);
    if (!created) throw new Error("Unable to create demo MCP key.");
  }
}

async function seedLedger(userId: string, cards: Awaited<ReturnType<typeof getCards>>, groceries: string, dining: string, supplies: string, travel: string) {
  const actor = { kind: "system", id: "demo-seed" } as const;
  for (const name of ["personal", "biz"]) requireSuccess(await addTag(userId, { name }, actor));
  const tags = await getTags(userId);
  const personal = tags.find((tag) => tag.name === "personal")!.id;
  const business = tags.find((tag) => tag.name === "biz")!.id;
  requireSuccess(await addAccount(userId, { name: "Everyday Checking", kind: "checking", tagId: personal }, actor));
  requireSuccess(await addAccount(userId, { name: "Business Checking", kind: "checking", tagId: business }, actor));
  requireSuccess(await addAccount(userId, { name: "Cash", kind: "cash", tagId: personal }, actor));
  const accounts = await getAccounts(userId);
  const everyday = accounts.find((account) => account.name === "Everyday Checking")!.id;
  const businessChecking = accounts.find((account) => account.name === "Business Checking")!.id;
  const cash = accounts.find((account) => account.name === "Cash")!.id;
  for (const card of cards) {
    requireSuccess(await setCardDefaults(userId, card.id, { accountId: everyday, tagId: personal }, actor));
  }
  for (const category of [groceries, dining]) requireSuccess(await setCategoryTag(userId, category, personal, true, actor));
  for (const category of [groceries, supplies]) requireSuccess(await setCategoryTag(userId, category, business, true, actor));
  // Fixed effective dates and balances keep the four target states reproducible
  // regardless of which calendar day the demo is reseeded.
  for (const target of [
    { envelopeId: groceries, cadence: "monthly", amountCents: 20000, dueDate: "2026-12-31" },
    { envelopeId: dining, cadence: "goal", amountCents: 20000, startDate: "2020-01-01", dueDate: "2020-12-31" },
    { envelopeId: supplies, cadence: "quarterly", amountCents: 25000, dueDate: null },
  ] as const) {
    requireSuccess(await setCategoryTarget(userId, actor, { ...target, effectiveDate: "2020-01-01" }));
  }

  requireSuccess(await addTransaction(userId, {
    accountId: cash, kind: "adjustment", date: "2026-12-01", payee: "Starting balance", amountCents: 150000,
    source: "manual", cleared: true, lines: [{ envelopeId: null, amountCents: 150000 }],
  }, actor));
  requireSuccess(await addTransaction(userId, {
    accountId: everyday, otherAccountId: businessChecking, kind: "transfer", date: "2026-12-16",
    payee: "Example Transfer", amountCents: -30000, source: "manual", cleared: true, tagId: null, lines: [],
  }, actor));
  requireSuccess(await addTransaction(userId, {
    accountId: cash, kind: "expense", date: "2026-12-17", payee: "Example Farmers Market", amountCents: -2400,
    source: "manual", lines: [{ envelopeId: groceries, amountCents: -2400 }],
  }, actor));
  requireSuccess(await addTransaction(userId, {
    accountId: everyday, kind: "expense", date: "2026-12-19", payee: "Example Card Payment", amountCents: -48690,
    source: "card_payment", cleared: true, lines: [{ envelopeId: groceries, amountCents: -8412 }, { envelopeId: dining, amountCents: -40278 }],
  }, actor));
  requireSuccess(await saveBatch(userId, [
    {
      accountId: businessChecking, kind: "income", date: "2026-12-20", payee: "Example Consulting", amountCents: 120000,
      source: "mcp", sourceId: "demo-income", cleared: true,
      lines: [
        { envelopeId: groceries, amountCents: 40000 }, { envelopeId: dining, amountCents: 50000 },
        { envelopeId: supplies, amountCents: 15000 },
        { envelopeId: travel, amountCents: 10000 }, { envelopeId: null, amountCents: 5000 },
      ],
    },
    {
      accountId: everyday, kind: "expense", date: "2026-12-18", payee: "Example Corner Market", amountCents: -6240,
      source: "mcp", sourceId: "demo-market", cleared: true, notes: "Groceries and dinner",
      lines: [{ envelopeId: groceries, amountCents: -4840 }, { envelopeId: dining, amountCents: -1400 }],
    },
    {
      accountId: businessChecking, kind: "expense", date: "2026-12-18", payee: "Example Hosting", amountCents: -1200,
      source: "mcp", sourceId: "demo-hosting", cleared: true, lines: [{ envelopeId: null, amountCents: -1200 }],
    },
  ], actor));
  // A saved manual fill leaves Example Consulting as an unused deposit.
  requireSuccess(await saveFill(userId, actor, {
    name: "Example earlier fill", date: "2026-12-20", depositId: null,
    lines: [{ envelopeId: supplies, amountCents: 1200 }],
  }));
}
