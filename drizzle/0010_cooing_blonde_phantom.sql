SELECT pg_advisory_xact_lock(169883, 2);--> statement-breakpoint
-- Match the budget table lock order documented for migrations.
LOCK TABLE "card", "folder", "envelope" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DROP INDEX "card_name_ownerless_unique";--> statement-breakpoint
DROP INDEX "folder_root_name_ownerless_unique";--> statement-breakpoint
DROP INDEX "folder_sibling_name_ownerless_unique";--> statement-breakpoint
DROP INDEX "envelope_root_name_ownerless_unique";--> statement-breakpoint
DROP INDEX "envelope_folder_name_ownerless_unique";
