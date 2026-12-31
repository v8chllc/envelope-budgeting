CREATE TABLE "user_access" (
	"email" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"generation" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN "access_generation" text;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "last_sign_in_at" timestamp with time zone;