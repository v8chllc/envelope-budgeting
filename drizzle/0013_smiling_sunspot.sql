SELECT pg_advisory_xact_lock(169883, 2);--> statement-breakpoint
CREATE TABLE "budget_setting" (
	"user_id" text PRIMARY KEY NOT NULL,
	"fills_per_month" bigint NOT NULL,
	CONSTRAINT "fills_per_month_valid" CHECK ("budget_setting"."fills_per_month" > 0 and "budget_setting"."fills_per_month" <= 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE "fill" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"date" date NOT NULL,
	"deposit_id" text,
	CONSTRAINT "fill_deposit_id_unique" UNIQUE("deposit_id"),
	CONSTRAINT "fill_name_valid" CHECK (length(btrim("fill"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "fill_line" (
	"fill_id" text NOT NULL,
	"envelope_id" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	CONSTRAINT "fill_line_fill_id_envelope_id_pk" PRIMARY KEY("fill_id","envelope_id"),
	CONSTRAINT "fill_line_amount_valid" CHECK ("fill_line"."amount_cents" > 0 and "fill_line"."amount_cents" <= 9007199254740991)
);
--> statement-breakpoint
ALTER TABLE "change_log" DROP CONSTRAINT "change_log_entity_valid";--> statement-breakpoint
ALTER TABLE "budget_setting" ADD CONSTRAINT "budget_setting_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fill" ADD CONSTRAINT "fill_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fill" ADD CONSTRAINT "fill_deposit_id_ledger_transaction_id_fk" FOREIGN KEY ("deposit_id") REFERENCES "public"."ledger_transaction"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fill_line" ADD CONSTRAINT "fill_line_fill_id_fill_id_fk" FOREIGN KEY ("fill_id") REFERENCES "public"."fill"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fill_line" ADD CONSTRAINT "fill_line_envelope_id_envelope_id_fk" FOREIGN KEY ("envelope_id") REFERENCES "public"."envelope"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_log" ADD CONSTRAINT "change_log_entity_valid" CHECK ("change_log"."entity" in ('account', 'tag', 'category_tag', 'card_defaults', 'transaction', 'batch', 'envelope_target', 'fill', 'budget_setting'));