CREATE TABLE "card" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"format" text NOT NULL,
	CONSTRAINT "card_format_valid" CHECK ("card"."format" in ('amex', 'chase')),
	CONSTRAINT "card_name_valid" CHECK (length(btrim("card"."name")) > 0 and length("card"."name") <= 100)
);
--> statement-breakpoint
CREATE TABLE "envelope" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"folder_id" text,
	CONSTRAINT "envelope_name_valid" CHECK (length(btrim("envelope"."name")) > 0 and length("envelope"."name") <= 100)
);
--> statement-breakpoint
CREATE TABLE "folder" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"parent_folder_id" text,
	CONSTRAINT "folder_name_valid" CHECK (length(btrim("folder"."name")) > 0 and length("folder"."name") <= 100)
);
--> statement-breakpoint
ALTER TABLE "envelope" ADD CONSTRAINT "envelope_folder_id_folder_id_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."folder"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder" ADD CONSTRAINT "folder_parent_folder_id_folder_id_fk" FOREIGN KEY ("parent_folder_id") REFERENCES "public"."folder"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "card_name_unique" ON "card" USING btree (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "envelope_root_name_unique" ON "envelope" USING btree (lower("name")) WHERE "envelope"."folder_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "envelope_folder_name_unique" ON "envelope" USING btree ("folder_id",lower("name")) WHERE "envelope"."folder_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "folder_root_name_unique" ON "folder" USING btree (lower("name")) WHERE "folder"."parent_folder_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "folder_sibling_name_unique" ON "folder" USING btree ("parent_folder_id",lower("name")) WHERE "folder"."parent_folder_id" is not null;