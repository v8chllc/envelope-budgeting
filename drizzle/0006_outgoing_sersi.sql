SELECT pg_advisory_xact_lock(169883, 2);--> statement-breakpoint
LOCK TABLE "card" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
CREATE TABLE "budget_account" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"tag_id" text,
	CONSTRAINT "budget_account_name_valid" CHECK (length(btrim("budget_account"."name")) > 0 and length("budget_account"."name") <= 100),
	CONSTRAINT "budget_account_kind_valid" CHECK ("budget_account"."kind" in ('checking', 'savings', 'cash'))
);
--> statement-breakpoint
CREATE TABLE "category_tag" (
	"envelope_id" text NOT NULL,
	"tag_id" text NOT NULL,
	CONSTRAINT "category_tag_envelope_id_tag_id_pk" PRIMARY KEY("envelope_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "change_log" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"batch_id" text,
	"entity" text NOT NULL,
	"entity_id" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	CONSTRAINT "change_log_actor_kind_valid" CHECK ("change_log"."actor_kind" in ('user', 'mcp', 'import', 'system')),
	CONSTRAINT "change_log_entity_valid" CHECK ("change_log"."entity" in ('account', 'tag', 'category_tag', 'card_defaults', 'transaction', 'batch'))
);
--> statement-breakpoint
CREATE TABLE "import_batch" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undo_blocked" boolean DEFAULT false NOT NULL,
	"undone_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ledger_transaction" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"other_account_id" text,
	"kind" text NOT NULL,
	"date" date NOT NULL,
	"payee" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"cleared" boolean DEFAULT false NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"tag_id" text,
	"source" text NOT NULL,
	"source_id" text,
	"batch_id" text,
	CONSTRAINT "ledger_transaction_kind_valid" CHECK ("ledger_transaction"."kind" in ('expense', 'income', 'transfer', 'adjustment')),
	CONSTRAINT "ledger_transaction_transfer_valid" CHECK (("ledger_transaction"."kind" = 'transfer' and "ledger_transaction"."other_account_id" is not null and "ledger_transaction"."other_account_id" <> "ledger_transaction"."account_id") or ("ledger_transaction"."kind" <> 'transfer' and "ledger_transaction"."other_account_id" is null))
);
--> statement-breakpoint
CREATE TABLE "tag" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "tag_name_valid" CHECK (length(btrim("tag"."name")) > 0 and length("tag"."name") <= 100)
);
--> statement-breakpoint
CREATE TABLE "transaction_line" (
	"transaction_id" text NOT NULL,
	"position" integer NOT NULL,
	"envelope_id" text,
	"amount_cents" bigint NOT NULL,
	CONSTRAINT "transaction_line_transaction_id_position_pk" PRIMARY KEY("transaction_id","position")
);
--> statement-breakpoint
ALTER TABLE "card" ADD COLUMN "default_account_id" text;--> statement-breakpoint
ALTER TABLE "card" ADD COLUMN "default_tag_id" text;--> statement-breakpoint
ALTER TABLE "budget_account" ADD CONSTRAINT "budget_account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_account" ADD CONSTRAINT "budget_account_tag_id_tag_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tag"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_tag" ADD CONSTRAINT "category_tag_envelope_id_envelope_id_fk" FOREIGN KEY ("envelope_id") REFERENCES "public"."envelope"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_tag" ADD CONSTRAINT "category_tag_tag_id_tag_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tag"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_log" ADD CONSTRAINT "change_log_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_log" ADD CONSTRAINT "change_log_batch_id_import_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batch"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batch" ADD CONSTRAINT "import_batch_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transaction" ADD CONSTRAINT "ledger_transaction_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transaction" ADD CONSTRAINT "ledger_transaction_account_id_budget_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."budget_account"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transaction" ADD CONSTRAINT "ledger_transaction_other_account_id_budget_account_id_fk" FOREIGN KEY ("other_account_id") REFERENCES "public"."budget_account"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transaction" ADD CONSTRAINT "ledger_transaction_tag_id_tag_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tag"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transaction" ADD CONSTRAINT "ledger_transaction_batch_id_import_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batch"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag" ADD CONSTRAINT "tag_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_line" ADD CONSTRAINT "transaction_line_transaction_id_ledger_transaction_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."ledger_transaction"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_line" ADD CONSTRAINT "transaction_line_envelope_id_envelope_id_fk" FOREIGN KEY ("envelope_id") REFERENCES "public"."envelope"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "budget_account_name_unique" ON "budget_account" USING btree ("user_id",budget_case_fold("name") collate "C");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_transaction_source_unique" ON "ledger_transaction" USING btree ("account_id","source","source_id") WHERE "ledger_transaction"."source_id" is not null and "ledger_transaction"."source_id" <> '';--> statement-breakpoint
CREATE UNIQUE INDEX "tag_name_unique" ON "tag" USING btree ("user_id",budget_case_fold("name") collate "C");--> statement-breakpoint
ALTER TABLE "card" ADD CONSTRAINT "card_default_account_id_budget_account_id_fk" FOREIGN KEY ("default_account_id") REFERENCES "public"."budget_account"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card" ADD CONSTRAINT "card_default_tag_id_tag_id_fk" FOREIGN KEY ("default_tag_id") REFERENCES "public"."tag"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE FUNCTION reject_change_log_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Change log entries are append-only';
END;
$$;--> statement-breakpoint
CREATE TRIGGER change_log_append_only BEFORE UPDATE OR DELETE ON "change_log"
FOR EACH ROW EXECUTE FUNCTION reject_change_log_mutation();
