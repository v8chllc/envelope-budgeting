SELECT pg_advisory_xact_lock(169883, 2);--> statement-breakpoint
-- Match the multi-table read order: card or rules, then folder, then envelope.
LOCK TABLE "user", "card", "payee_mapping", "transaction_note", "folder", "envelope" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DROP INDEX "card_name_unique";--> statement-breakpoint
DROP INDEX "envelope_root_name_unique";--> statement-breakpoint
DROP INDEX "envelope_folder_name_unique";--> statement-breakpoint
DROP INDEX "folder_root_name_unique";--> statement-breakpoint
DROP INDEX "folder_sibling_name_unique";--> statement-breakpoint
ALTER TABLE "card" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "envelope" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "folder" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "payee_mapping" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "transaction_note" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "card" ADD CONSTRAINT "card_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "envelope" ADD CONSTRAINT "envelope_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder" ADD CONSTRAINT "folder_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payee_mapping" ADD CONSTRAINT "payee_mapping_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_note" ADD CONSTRAINT "transaction_note_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
DO $$
DECLARE
  owner_count integer;
  owner_id text;
BEGIN
  IF EXISTS (SELECT 1 FROM folder) OR EXISTS (SELECT 1 FROM envelope)
     OR EXISTS (SELECT 1 FROM card) OR EXISTS (SELECT 1 FROM payee_mapping)
     OR EXISTS (SELECT 1 FROM transaction_note) THEN
    SELECT count(*), min(id) INTO owner_count, owner_id FROM "user";
    IF owner_count <> 1 THEN
      RAISE EXCEPTION 'Budget ownership backfill requires exactly one user; found %', owner_count;
    END IF;
    UPDATE folder SET user_id = owner_id;
    UPDATE envelope SET user_id = owner_id;
    UPDATE card SET user_id = owner_id;
    UPDATE payee_mapping SET user_id = owner_id;
    UPDATE transaction_note SET user_id = owner_id;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX "card_name_ownerless_unique" ON "card" USING btree (budget_case_fold("name") collate "C") WHERE "card"."user_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "envelope_root_name_ownerless_unique" ON "envelope" USING btree (budget_case_fold("name") collate "C") WHERE "envelope"."user_id" is null and "envelope"."folder_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "envelope_folder_name_ownerless_unique" ON "envelope" USING btree ("folder_id",budget_case_fold("name") collate "C") WHERE "envelope"."user_id" is null and "envelope"."folder_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "folder_root_name_ownerless_unique" ON "folder" USING btree (budget_case_fold("name") collate "C") WHERE "folder"."user_id" is null and "folder"."parent_folder_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "folder_sibling_name_ownerless_unique" ON "folder" USING btree ("parent_folder_id",budget_case_fold("name") collate "C") WHERE "folder"."user_id" is null and "folder"."parent_folder_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "card_name_unique" ON "card" USING btree ("user_id",budget_case_fold("name") collate "C") WHERE "card"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "envelope_root_name_unique" ON "envelope" USING btree ("user_id",budget_case_fold("name") collate "C") WHERE "envelope"."user_id" is not null and "envelope"."folder_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "envelope_folder_name_unique" ON "envelope" USING btree ("user_id","folder_id",budget_case_fold("name") collate "C") WHERE "envelope"."user_id" is not null and "envelope"."folder_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "folder_root_name_unique" ON "folder" USING btree ("user_id",budget_case_fold("name") collate "C") WHERE "folder"."user_id" is not null and "folder"."parent_folder_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "folder_sibling_name_unique" ON "folder" USING btree ("user_id","parent_folder_id",budget_case_fold("name") collate "C") WHERE "folder"."user_id" is not null and "folder"."parent_folder_id" is not null;