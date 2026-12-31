import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, type AnyPgColumn } from "drizzle-orm/pg-core";
import { user } from "./auth-schema";

export const folder = pgTable("folder", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  parentFolderId: text("parent_folder_id").references((): AnyPgColumn => folder.id, { onDelete: "restrict" }),
}, (table) => [
  // Separate root and nested indexes make NULL parents unique as well.
  uniqueIndex("folder_root_name_unique").on(table.userId, sql`budget_case_fold(${table.name}) collate "C"`).where(sql`${table.userId} is not null and ${table.parentFolderId} is null`),
  uniqueIndex("folder_sibling_name_unique").on(table.userId, table.parentFolderId, sql`budget_case_fold(${table.name}) collate "C"`).where(sql`${table.userId} is not null and ${table.parentFolderId} is not null`),
  check("folder_name_valid", sql`length(btrim(${table.name})) > 0 and length(${table.name}) <= 100`),
]);

export const envelope = pgTable("envelope", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  folderId: text("folder_id").references(() => folder.id, { onDelete: "restrict" }),
}, (table) => [
  uniqueIndex("envelope_root_name_unique").on(table.userId, sql`budget_case_fold(${table.name}) collate "C"`).where(sql`${table.userId} is not null and ${table.folderId} is null`),
  uniqueIndex("envelope_folder_name_unique").on(table.userId, table.folderId, sql`budget_case_fold(${table.name}) collate "C"`).where(sql`${table.userId} is not null and ${table.folderId} is not null`),
  check("envelope_name_valid", sql`length(btrim(${table.name})) > 0 and length(${table.name}) <= 100`),
]);

export const targetCadences = ["monthly", "semi-monthly", "every-three-months", "quarterly", "annual", "goal"] as const;

export const envelopeTarget = pgTable("envelope_target", {
  envelopeId: text("envelope_id").notNull().references(() => envelope.id, { onDelete: "restrict" }),
  effectiveDate: date("effective_date", { mode: "string" }).notNull(),
  amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
  cadence: text("cadence", { enum: targetCadences }).notNull(),
  dueDate: date("due_date", { mode: "string" }),
  startDate: date("start_date", { mode: "string" }),
}, (table) => [
  primaryKey({ columns: [table.envelopeId, table.effectiveDate] }),
  check("envelope_target_amount_valid", sql`${table.amountCents} > 0 and ${table.amountCents} <= 9007199254740991`),
  check("envelope_target_cadence_valid", sql`${table.cadence} in ('monthly', 'semi-monthly', 'every-three-months', 'quarterly', 'annual', 'goal')`),
  check("envelope_target_start_valid", sql`(${table.cadence} = 'goal' and ${table.startDate} is not null and (${table.dueDate} is null or ${table.startDate} < ${table.dueDate})) or (${table.cadence} <> 'goal' and ${table.startDate} is null)`),
]);

export const payeeMapping = pgTable("payee_mapping", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  text: text("text").notNull(),
  envelopeId: text("envelope_id").notNull().references(() => envelope.id, { onDelete: "restrict" }),
});

export const transactionNote = pgTable("transaction_note", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  text: text("text").notNull(),
  envelopeId: text("envelope_id").notNull().references(() => envelope.id, { onDelete: "restrict" }),
  amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
  date: date("date", { mode: "string" }).notNull(),
});

export const tag = pgTable("tag", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
}, (table) => [
  uniqueIndex("tag_name_unique").on(table.userId, sql`budget_case_fold(${table.name}) collate "C"`),
  check("tag_name_valid", sql`length(btrim(${table.name})) > 0 and length(${table.name}) <= 100`),
]);

export const budgetAccount = pgTable("budget_account", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["checking", "savings", "cash"] }).notNull(),
  tagId: text("tag_id").references(() => tag.id, { onDelete: "restrict" }),
  minimumBalanceCents: bigint("minimum_balance_cents", { mode: "number" }),
}, (table) => [
  uniqueIndex("budget_account_name_unique").on(table.userId, sql`budget_case_fold(${table.name}) collate "C"`),
  check("budget_account_name_valid", sql`length(btrim(${table.name})) > 0 and length(${table.name}) <= 100`),
  check("budget_account_kind_valid", sql`${table.kind} in ('checking', 'savings', 'cash')`),
]);

export const categoryTag = pgTable("category_tag", {
  envelopeId: text("envelope_id").notNull().references(() => envelope.id, { onDelete: "restrict" }),
  tagId: text("tag_id").notNull().references(() => tag.id, { onDelete: "restrict" }),
}, (table) => [
  primaryKey({ columns: [table.envelopeId, table.tagId] }),
]);

export const card = pgTable("card", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  format: text("format", { enum: ["amex", "chase"] }).notNull(),
  defaultAccountId: text("default_account_id").references(() => budgetAccount.id, { onDelete: "restrict" }),
  defaultTagId: text("default_tag_id").references(() => tag.id, { onDelete: "restrict" }),
}, (table) => [
  uniqueIndex("card_name_unique").on(table.userId, sql`budget_case_fold(${table.name}) collate "C"`).where(sql`${table.userId} is not null`),
  check("card_format_valid", sql`${table.format} in ('amex', 'chase')`),
  check("card_name_valid", sql`length(btrim(${table.name})) > 0 and length(${table.name}) <= 100`),
]);

export const run = pgTable("run", {
  id: text("id").primaryKey(),
  cardId: text("card_id").notNull().references(() => card.id, { onDelete: "cascade" }).unique(),
  uploadedAt: timestamp("uploaded_at", { withTimezone: true }).defaultNow().notNull(),
  balanceCents: bigint("balance_cents", { mode: "number" }).notNull(),
  doneAt: timestamp("done_at", { withTimezone: true }),
  recordedPaymentId: text("recorded_payment_id").references(() => ledgerTransaction.id, { onDelete: "set null" }).unique(),
});

export const runRow = pgTable("run_row", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull().references(() => run.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  date: date("date", { mode: "string" }).notNull(),
  description: text("description").notNull(),
  amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
  open: boolean("open").default(false).notNull(),
  envelopeId: text("envelope_id").references(() => envelope.id, { onDelete: "restrict" }),
  categorySource: text("category_source", { enum: ["mapping", "note"] }),
}, (table) => [
  check("run_row_category_source_valid", sql`${table.categorySource} in ('mapping', 'note')`),
  uniqueIndex("run_row_position_unique").on(table.runId, table.position),
]);

export const importBatch = pgTable("import_batch", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  undoBlocked: boolean("undo_blocked").default(false).notNull(),
  undoneAt: timestamp("undone_at", { withTimezone: true }),
});

export const importPreview = pgTable("import_preview", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  changeCount: text("change_count").notNull(),
  transactions: jsonb("transactions").notNull(),
  consumed: boolean("consumed").default(false).notNull(),
});

export const ledgerTransaction = pgTable("ledger_transaction", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  accountId: text("account_id").notNull().references(() => budgetAccount.id, { onDelete: "restrict" }),
  otherAccountId: text("other_account_id").references(() => budgetAccount.id, { onDelete: "restrict" }),
  kind: text("kind", { enum: ["expense", "income", "transfer", "adjustment"] }).notNull(),
  date: date("date", { mode: "string" }).notNull(),
  payee: text("payee").notNull(),
  amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
  cleared: boolean("cleared").default(false).notNull(),
  notes: text("notes").notNull().default(""),
  tagId: text("tag_id").references(() => tag.id, { onDelete: "restrict" }),
  source: text("source").notNull(),
  sourceId: text("source_id"),
  importFingerprint: text("import_fingerprint"),
  batchId: text("batch_id").references(() => importBatch.id, { onDelete: "restrict" }),
}, (table) => [
  check("ledger_transaction_kind_valid", sql`${table.kind} in ('expense', 'income', 'transfer', 'adjustment')`),
  check("ledger_transaction_transfer_valid", sql`(${table.kind} = 'transfer' and ${table.otherAccountId} is not null and ${table.otherAccountId} <> ${table.accountId}) or (${table.kind} <> 'transfer' and ${table.otherAccountId} is null)`),
  uniqueIndex("ledger_transaction_fingerprint_unique").on(table.userId, table.importFingerprint),
  uniqueIndex("ledger_transaction_source_unique").on(table.accountId, table.source, table.sourceId).where(sql`${table.sourceId} is not null and ${table.sourceId} <> ''`),
]);

export const transactionLine = pgTable("transaction_line", {
  transactionId: text("transaction_id").notNull().references(() => ledgerTransaction.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  envelopeId: text("envelope_id").references(() => envelope.id, { onDelete: "restrict" }),
  amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.transactionId, table.position] }),
]);

export const fill = pgTable("fill", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  date: date("date", { mode: "string" }).notNull(),
  depositId: text("deposit_id").references(() => ledgerTransaction.id, { onDelete: "set null" }).unique(),
}, (table) => [
  check("fill_name_valid", sql`length(btrim(${table.name})) > 0`),
]);

export const fillLine = pgTable("fill_line", {
  fillId: text("fill_id").notNull().references(() => fill.id, { onDelete: "cascade" }),
  envelopeId: text("envelope_id").notNull().references(() => envelope.id, { onDelete: "restrict" }),
  amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.fillId, table.envelopeId] }),
  check("fill_line_amount_valid", sql`${table.amountCents} > 0 and ${table.amountCents} <= 9007199254740991`),
]);

export const budgetSetting = pgTable("budget_setting", {
  userId: text("user_id").primaryKey().references(() => user.id, { onDelete: "restrict" }),
  fillsPerMonth: bigint("fills_per_month", { mode: "number" }).notNull(),
}, (table) => [
  check("fills_per_month_valid", sql`${table.fillsPerMonth} > 0 and ${table.fillsPerMonth} <= 9007199254740991`),
]);

export const changeLog = pgTable("change_log", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "restrict" }),
  actorKind: text("actor_kind", { enum: ["user", "mcp", "import", "system"] }).notNull(),
  actorId: text("actor_id").notNull(),
  at: timestamp("at", { withTimezone: true }).defaultNow().notNull(),
  batchId: text("batch_id").references(() => importBatch.id, { onDelete: "restrict" }),
  entity: text("entity", { enum: ["account", "tag", "category_tag", "card_defaults", "transaction", "batch", "envelope_target", "fill", "budget_setting", "folder", "envelope", "envelope_merge"] }).notNull(),
  entityId: text("entity_id").notNull(),
  before: jsonb("before"),
  after: jsonb("after"),
}, (table) => [
  check("change_log_actor_kind_valid", sql`${table.actorKind} in ('user', 'mcp', 'import', 'system')`),
  check("change_log_entity_valid", sql`${table.entity} in ('account', 'tag', 'category_tag', 'card_defaults', 'transaction', 'batch', 'envelope_target', 'fill', 'budget_setting', 'folder', 'envelope', 'envelope_merge')`),
]);
