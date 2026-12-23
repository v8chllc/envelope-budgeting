SELECT pg_advisory_xact_lock(169883, 2);--> statement-breakpoint
CREATE TABLE "envelope_target" (
	"envelope_id" text NOT NULL,
	"effective_date" date NOT NULL,
	"amount_cents" bigint NOT NULL,
	"cadence" text NOT NULL,
	"due_date" date,
	"start_date" date,
	CONSTRAINT "envelope_target_envelope_id_effective_date_pk" PRIMARY KEY("envelope_id","effective_date"),
	CONSTRAINT "envelope_target_amount_valid" CHECK ("envelope_target"."amount_cents" > 0 and "envelope_target"."amount_cents" <= 9007199254740991),
	CONSTRAINT "envelope_target_cadence_valid" CHECK ("envelope_target"."cadence" in ('monthly', 'semi-monthly', 'every-three-months', 'quarterly', 'annual', 'goal')),
	CONSTRAINT "envelope_target_start_valid" CHECK (("envelope_target"."cadence" = 'goal' and "envelope_target"."start_date" is not null and ("envelope_target"."due_date" is null or "envelope_target"."start_date" < "envelope_target"."due_date")) or ("envelope_target"."cadence" <> 'goal' and "envelope_target"."start_date" is null))
);
--> statement-breakpoint
ALTER TABLE "change_log" DROP CONSTRAINT "change_log_entity_valid";--> statement-breakpoint
ALTER TABLE "envelope_target" ADD CONSTRAINT "envelope_target_envelope_id_envelope_id_fk" FOREIGN KEY ("envelope_id") REFERENCES "public"."envelope"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_log" ADD CONSTRAINT "change_log_entity_valid" CHECK ("change_log"."entity" in ('account', 'tag', 'category_tag', 'card_defaults', 'transaction', 'batch', 'envelope_target'));
