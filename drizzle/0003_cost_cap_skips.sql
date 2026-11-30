CREATE TYPE "public"."answer_skip_reason" AS ENUM('cost_cap');--> statement-breakpoint
CREATE TYPE "public"."scan_stop_reason" AS ENUM('cost_cap');--> statement-breakpoint
ALTER TABLE "answers" ADD COLUMN "skip_reason" "answer_skip_reason";--> statement-breakpoint
ALTER TABLE "scans" ADD COLUMN "stop_reason" "scan_stop_reason";