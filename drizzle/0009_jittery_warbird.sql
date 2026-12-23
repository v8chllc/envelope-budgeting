SELECT pg_advisory_xact_lock(169883, 2);--> statement-breakpoint
-- Match the multi-table read order: card or rules, then folder, then envelope.
LOCK TABLE "user", "card", "payee_mapping", "transaction_note", "folder", "envelope" IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
DO $$
DECLARE
  owner_count integer;
  owner_id text;
  collision_name text;
BEGIN
  IF EXISTS (SELECT 1 FROM folder WHERE user_id IS NULL)
     OR EXISTS (SELECT 1 FROM envelope WHERE user_id IS NULL)
     OR EXISTS (SELECT 1 FROM card WHERE user_id IS NULL)
     OR EXISTS (SELECT 1 FROM payee_mapping WHERE user_id IS NULL)
     OR EXISTS (SELECT 1 FROM transaction_note WHERE user_id IS NULL) THEN
    SELECT count(*), min(id) INTO owner_count, owner_id FROM "user";
    IF owner_count <> 1 THEN
      RAISE EXCEPTION 'Budget ownership backfill requires exactly one user; found %', owner_count;
    END IF;
    SELECT legacy.name INTO collision_name
    FROM card legacy JOIN card owned
      ON budget_case_fold(legacy.name) COLLATE "C" = budget_case_fold(owned.name) COLLATE "C"
    WHERE legacy.user_id IS NULL AND owned.user_id = owner_id
    LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Budget ownership backfill collision in card: %', collision_name;
    END IF;
    SELECT legacy.name INTO collision_name
    FROM folder legacy JOIN folder owned
      ON budget_case_fold(legacy.name) COLLATE "C" = budget_case_fold(owned.name) COLLATE "C"
      AND legacy.parent_folder_id IS NOT DISTINCT FROM owned.parent_folder_id
    WHERE legacy.user_id IS NULL AND owned.user_id = owner_id
    LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Budget ownership backfill collision in folder: %', collision_name;
    END IF;
    SELECT legacy.name INTO collision_name
    FROM envelope legacy JOIN envelope owned
      ON budget_case_fold(legacy.name) COLLATE "C" = budget_case_fold(owned.name) COLLATE "C"
      AND legacy.folder_id IS NOT DISTINCT FROM owned.folder_id
    WHERE legacy.user_id IS NULL AND owned.user_id = owner_id
    LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Budget ownership backfill collision in envelope: %', collision_name;
    END IF;
    UPDATE card SET user_id = owner_id WHERE user_id IS NULL;
    UPDATE payee_mapping SET user_id = owner_id WHERE user_id IS NULL;
    UPDATE transaction_note SET user_id = owner_id WHERE user_id IS NULL;
    UPDATE folder SET user_id = owner_id WHERE user_id IS NULL;
    UPDATE envelope SET user_id = owner_id WHERE user_id IS NULL;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "card" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "envelope" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "folder" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "payee_mapping" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "transaction_note" ALTER COLUMN "user_id" SET NOT NULL;