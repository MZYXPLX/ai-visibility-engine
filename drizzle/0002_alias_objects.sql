-- Aliases become objects { "value": "...", "caseSensitive"?: true } (DECISIONS.md D46).
-- Hand-written instead of the generated "SET DATA TYPE jsonb", which Postgres cannot do for
-- text[] without a conversion: each existing alias is kept as { "value": alias } (case-insensitive).
ALTER TABLE "brands" ADD COLUMN "aliases_new" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "brands" SET "aliases_new" = COALESCE((SELECT jsonb_agg(jsonb_build_object('value', a)) FROM unnest("aliases") AS a), '[]'::jsonb);--> statement-breakpoint
ALTER TABLE "brands" DROP COLUMN "aliases";--> statement-breakpoint
ALTER TABLE "brands" RENAME COLUMN "aliases_new" TO "aliases";--> statement-breakpoint
ALTER TABLE "competitors" ADD COLUMN "aliases_new" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "competitors" SET "aliases_new" = COALESCE((SELECT jsonb_agg(jsonb_build_object('value', a)) FROM unnest("aliases") AS a), '[]'::jsonb);--> statement-breakpoint
ALTER TABLE "competitors" DROP COLUMN "aliases";--> statement-breakpoint
ALTER TABLE "competitors" RENAME COLUMN "aliases_new" TO "aliases";
