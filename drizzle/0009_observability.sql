CREATE TABLE "app_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"level" text NOT NULL,
	"source" text NOT NULL,
	"name" text NOT NULL,
	"message" text,
	"fingerprint" text,
	"request_id" text,
	"digest" text,
	"user_id" uuid,
	"route" text,
	"method" text,
	"status" integer,
	"duration_ms" integer,
	"release" text,
	"details" jsonb
);
--> statement-breakpoint
CREATE TABLE "error_groups" (
	"fingerprint" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"name" text NOT NULL,
	"message" text,
	"route" text,
	"first_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"last_release" text,
	"status" text DEFAULT 'open' NOT NULL,
	"status_changed_at" timestamp with time zone,
	"status_changed_by" text,
	"notified_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "app_events" ADD CONSTRAINT "app_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_events_at_idx" ON "app_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "app_events_level_at_idx" ON "app_events" USING btree ("level","at");--> statement-breakpoint
CREATE INDEX "app_events_name_at_idx" ON "app_events" USING btree ("name","at");--> statement-breakpoint
CREATE INDEX "app_events_fingerprint_idx" ON "app_events" USING btree ("fingerprint");--> statement-breakpoint
CREATE INDEX "app_events_request_idx" ON "app_events" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "app_events_digest_idx" ON "app_events" USING btree ("digest");--> statement-breakpoint
CREATE INDEX "app_events_user_idx" ON "app_events" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "error_groups_last_seen_idx" ON "error_groups" USING btree ("last_seen");