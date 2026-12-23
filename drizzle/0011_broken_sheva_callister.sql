SELECT pg_advisory_xact_lock(169883, 2);--> statement-breakpoint
ALTER TABLE "run" ADD COLUMN "recorded_payment_id" text;--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_recorded_payment_id_ledger_transaction_id_fk" FOREIGN KEY ("recorded_payment_id") REFERENCES "public"."ledger_transaction"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_recorded_payment_id_unique" UNIQUE("recorded_payment_id");