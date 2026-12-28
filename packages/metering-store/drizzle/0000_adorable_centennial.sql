CREATE TABLE `usage_fact_daily` (
	`organization_id` text NOT NULL,
	`project_id` text NOT NULL,
	`meter` text NOT NULL,
	`day` text NOT NULL,
	`units` integer NOT NULL,
	`input_tokens` integer,
	`cache_read_input_tokens` integer,
	`cache_creation_input_tokens` integer,
	`output_tokens` integer,
	`reasoning_output_tokens` integer,
	`updated_at` integer NOT NULL,
	CONSTRAINT "usage_fact_daily_meter_check" CHECK(meter in ('gateway_requests', 'telemetry_records', 'check_runs', 'model_tokens', 'storage_byte_days')),
	CONSTRAINT "usage_fact_daily_units_check" CHECK("usage_fact_daily"."units" > 0),
	CONSTRAINT "usage_fact_daily_token_usage_check" CHECK(("usage_fact_daily"."meter" = 'model_tokens'
      AND "usage_fact_daily"."input_tokens" IS NOT NULL AND "usage_fact_daily"."input_tokens" >= 0
      AND "usage_fact_daily"."cache_read_input_tokens" IS NOT NULL AND "usage_fact_daily"."cache_read_input_tokens" >= 0
      AND "usage_fact_daily"."cache_creation_input_tokens" IS NOT NULL AND "usage_fact_daily"."cache_creation_input_tokens" >= 0
      AND "usage_fact_daily"."output_tokens" IS NOT NULL AND "usage_fact_daily"."output_tokens" >= 0
      AND "usage_fact_daily"."reasoning_output_tokens" IS NOT NULL AND "usage_fact_daily"."reasoning_output_tokens" >= 0
      AND "usage_fact_daily"."input_tokens" + "usage_fact_daily"."cache_read_input_tokens" + "usage_fact_daily"."cache_creation_input_tokens"
        + "usage_fact_daily"."output_tokens" + "usage_fact_daily"."reasoning_output_tokens" = "usage_fact_daily"."units")
      OR ("usage_fact_daily"."meter" <> 'model_tokens'
        AND "usage_fact_daily"."input_tokens" IS NULL
        AND "usage_fact_daily"."cache_read_input_tokens" IS NULL
        AND "usage_fact_daily"."cache_creation_input_tokens" IS NULL
        AND "usage_fact_daily"."output_tokens" IS NULL
        AND "usage_fact_daily"."reasoning_output_tokens" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `usage_fact_daily_unique` ON `usage_fact_daily` (`organization_id`,`project_id`,`meter`,`day`);--> statement-breakpoint
CREATE INDEX `idx_usage_fact_daily_org_day` ON `usage_fact_daily` (`organization_id`,`day`);--> statement-breakpoint
CREATE TABLE `usage_fact_period` (
	`organization_id` text NOT NULL,
	`project_id` text NOT NULL,
	`meter` text NOT NULL,
	`period_start` integer NOT NULL,
	`units` integer NOT NULL,
	`input_tokens` integer,
	`cache_read_input_tokens` integer,
	`cache_creation_input_tokens` integer,
	`output_tokens` integer,
	`reasoning_output_tokens` integer,
	`updated_at` integer NOT NULL,
	CONSTRAINT "usage_fact_period_meter_check" CHECK(meter in ('gateway_requests', 'telemetry_records', 'check_runs', 'model_tokens', 'storage_byte_days')),
	CONSTRAINT "usage_fact_period_units_check" CHECK("usage_fact_period"."units" > 0),
	CONSTRAINT "usage_fact_period_token_usage_check" CHECK(("usage_fact_period"."meter" = 'model_tokens'
      AND "usage_fact_period"."input_tokens" IS NOT NULL AND "usage_fact_period"."input_tokens" >= 0
      AND "usage_fact_period"."cache_read_input_tokens" IS NOT NULL AND "usage_fact_period"."cache_read_input_tokens" >= 0
      AND "usage_fact_period"."cache_creation_input_tokens" IS NOT NULL AND "usage_fact_period"."cache_creation_input_tokens" >= 0
      AND "usage_fact_period"."output_tokens" IS NOT NULL AND "usage_fact_period"."output_tokens" >= 0
      AND "usage_fact_period"."reasoning_output_tokens" IS NOT NULL AND "usage_fact_period"."reasoning_output_tokens" >= 0
      AND "usage_fact_period"."input_tokens" + "usage_fact_period"."cache_read_input_tokens" + "usage_fact_period"."cache_creation_input_tokens"
        + "usage_fact_period"."output_tokens" + "usage_fact_period"."reasoning_output_tokens" = "usage_fact_period"."units")
      OR ("usage_fact_period"."meter" <> 'model_tokens'
        AND "usage_fact_period"."input_tokens" IS NULL
        AND "usage_fact_period"."cache_read_input_tokens" IS NULL
        AND "usage_fact_period"."cache_creation_input_tokens" IS NULL
        AND "usage_fact_period"."output_tokens" IS NULL
        AND "usage_fact_period"."reasoning_output_tokens" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `usage_fact_period_unique` ON `usage_fact_period` (`organization_id`,`project_id`,`meter`,`period_start`);--> statement-breakpoint
CREATE INDEX `idx_usage_fact_period_org_start` ON `usage_fact_period` (`organization_id`,`period_start`);--> statement-breakpoint
CREATE TABLE `usage_fact_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`occurred_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`payload` text,
	`warehouse_attempted_at` integer DEFAULT 0 NOT NULL,
	`warehouse_delivered_at` integer,
	CONSTRAINT "usage_fact_receipts_delivery_check" CHECK(
      ("usage_fact_receipts"."warehouse_delivered_at" IS NULL AND "usage_fact_receipts"."payload" IS NOT NULL)
      OR ("usage_fact_receipts"."warehouse_delivered_at" IS NOT NULL AND "usage_fact_receipts"."payload" IS NULL)),
	CONSTRAINT "usage_fact_receipts_deadline_check" CHECK("usage_fact_receipts"."expires_at" > "usage_fact_receipts"."occurred_at")
);
--> statement-breakpoint
CREATE INDEX `idx_usage_fact_receipts_expiration` ON `usage_fact_receipts` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_usage_fact_receipts_pending` ON `usage_fact_receipts` (`warehouse_attempted_at`,`created_at`,`id`) WHERE "usage_fact_receipts"."warehouse_delivered_at" IS NULL;