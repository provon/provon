ALTER TABLE `task_runners` ADD `accepting_tasks` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `task_runners` ADD `launch_profile` text DEFAULT '{"command":null,"arguments":[]}' NOT NULL;--> statement-breakpoint
ALTER TABLE `task_runners` ADD `credential_key_id` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `task_runners` ADD `agent_credential_key_id` text;--> statement-breakpoint
ALTER TABLE `task_runners` ADD `disconnected_at` integer;--> statement-breakpoint
UPDATE `task_runners`
SET `capabilities` = json_set(
  `capabilities`,
  '$.model_discovery',
  json('{"source":"fallback","reason":"Model discovery provenance was not reported."}')
)
WHERE json_extract(`capabilities`, '$.model_discovery') IS NULL;--> statement-breakpoint
CREATE TABLE `task_runner_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`runner_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`result` text,
	`error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`completed_at` integer,
	FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`runner_id`) REFERENCES `task_runners`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_task_runner_checks_runner_created` ON `task_runner_checks` (`runner_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_task_runner_checks_runner_status_updated` ON `task_runner_checks` (`runner_id`,`status`,`updated_at`);
