CREATE TABLE "import_preview" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"change_count" text NOT NULL,
	"transactions" jsonb NOT NULL,
	"consumed" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ledger_transaction" ADD COLUMN "import_fingerprint" text;--> statement-breakpoint
ALTER TABLE "import_preview" ADD CONSTRAINT "import_preview_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_transaction_fingerprint_unique" ON "ledger_transaction" USING btree ("user_id","import_fingerprint");