import { sql } from "drizzle-orm";
import { check, pgTable, text, uniqueIndex, type AnyPgColumn } from "drizzle-orm/pg-core";

export const folder = pgTable("folder", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  parentFolderId: text("parent_folder_id").references((): AnyPgColumn => folder.id, { onDelete: "restrict" }),
}, (table) => [
  // Separate root and nested indexes make NULL parents unique as well.
  uniqueIndex("folder_root_name_unique").on(sql`budget_case_fold(${table.name}) collate "C"`).where(sql`${table.parentFolderId} is null`),
  uniqueIndex("folder_sibling_name_unique").on(table.parentFolderId, sql`budget_case_fold(${table.name}) collate "C"`).where(sql`${table.parentFolderId} is not null`),
  check("folder_name_valid", sql`length(btrim(${table.name})) > 0 and length(${table.name}) <= 100`),
]);

export const envelope = pgTable("envelope", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  folderId: text("folder_id").references(() => folder.id, { onDelete: "restrict" }),
}, (table) => [
  uniqueIndex("envelope_root_name_unique").on(sql`budget_case_fold(${table.name}) collate "C"`).where(sql`${table.folderId} is null`),
  uniqueIndex("envelope_folder_name_unique").on(table.folderId, sql`budget_case_fold(${table.name}) collate "C"`).where(sql`${table.folderId} is not null`),
  check("envelope_name_valid", sql`length(btrim(${table.name})) > 0 and length(${table.name}) <= 100`),
]);

export const card = pgTable("card", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  format: text("format", { enum: ["amex", "chase"] }).notNull(),
}, (table) => [
  uniqueIndex("card_name_unique").on(sql`budget_case_fold(${table.name}) collate "C"`),
  check("card_format_valid", sql`${table.format} in ('amex', 'chase')`),
  check("card_name_valid", sql`length(btrim(${table.name})) > 0 and length(${table.name}) <= 100`),
]);
