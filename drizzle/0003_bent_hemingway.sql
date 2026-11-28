CREATE COLLATION "case_insensitive" (provider = icu, locale = 'und-u-ks-level2', deterministic = false);--> statement-breakpoint
DROP INDEX "card_name_unique";--> statement-breakpoint
DROP INDEX "envelope_root_name_unique";--> statement-breakpoint
DROP INDEX "envelope_folder_name_unique";--> statement-breakpoint
DROP INDEX "folder_root_name_unique";--> statement-breakpoint
DROP INDEX "folder_sibling_name_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "card_name_unique" ON "card" USING btree ("name" collate "case_insensitive");--> statement-breakpoint
CREATE UNIQUE INDEX "envelope_root_name_unique" ON "envelope" USING btree ("name" collate "case_insensitive") WHERE "envelope"."folder_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "envelope_folder_name_unique" ON "envelope" USING btree ("folder_id","name" collate "case_insensitive") WHERE "envelope"."folder_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "folder_root_name_unique" ON "folder" USING btree ("name" collate "case_insensitive") WHERE "folder"."parent_folder_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "folder_sibling_name_unique" ON "folder" USING btree ("parent_folder_id","name" collate "case_insensitive") WHERE "folder"."parent_folder_id" is not null;