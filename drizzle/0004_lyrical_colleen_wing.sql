CREATE TABLE "payee_mapping" (
	"id" text PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"envelope_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transaction_note" (
	"id" text PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"envelope_id" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"date" date NOT NULL
);
--> statement-breakpoint
ALTER TABLE "run_row" ADD COLUMN "category_source" text;--> statement-breakpoint
ALTER TABLE "payee_mapping" ADD CONSTRAINT "payee_mapping_envelope_id_envelope_id_fk" FOREIGN KEY ("envelope_id") REFERENCES "public"."envelope"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_note" ADD CONSTRAINT "transaction_note_envelope_id_envelope_id_fk" FOREIGN KEY ("envelope_id") REFERENCES "public"."envelope"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_row" ADD CONSTRAINT "run_row_category_source_valid" CHECK ("run_row"."category_source" in ('mapping', 'note'));