CREATE TABLE "run" (
	"id" text PRIMARY KEY NOT NULL,
	"card_id" text NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"balance_cents" bigint NOT NULL,
	"done_at" timestamp with time zone,
	CONSTRAINT "run_card_id_unique" UNIQUE("card_id")
);
--> statement-breakpoint
CREATE TABLE "run_row" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"position" integer NOT NULL,
	"date" date NOT NULL,
	"description" text NOT NULL,
	"amount_cents" bigint NOT NULL,
	"open" boolean DEFAULT false NOT NULL,
	"envelope_id" text
);
--> statement-breakpoint
ALTER TABLE "run" ADD CONSTRAINT "run_card_id_card_id_fk" FOREIGN KEY ("card_id") REFERENCES "public"."card"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_row" ADD CONSTRAINT "run_row_run_id_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_row" ADD CONSTRAINT "run_row_envelope_id_envelope_id_fk" FOREIGN KEY ("envelope_id") REFERENCES "public"."envelope"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "run_row_position_unique" ON "run_row" USING btree ("run_id","position");