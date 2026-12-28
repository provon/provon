CREATE TABLE `background_coordinator_leases` (
	`coordinator_key` text PRIMARY KEY NOT NULL,
	`owner_id` text,
	`next_run_at` integer NOT NULL,
	`locked_until` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_background_coordinator_leases_next_run` ON `background_coordinator_leases` (`next_run_at`);--> statement-breakpoint
CREATE TABLE `agent_task_comments` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`task_id` text NOT NULL,
	`kind` text NOT NULL,
	`author_type` text NOT NULL,
	`author_id` text NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`,`task_id`) REFERENCES `agent_tasks`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_agent_task_comments_task_created` ON `agent_task_comments` (`project_id`,`task_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `agent_task_messages` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`task_id` text NOT NULL,
	`run_id` text NOT NULL,
	`seq` integer NOT NULL,
	`kind` text NOT NULL,
	`payload` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`,`run_id`) REFERENCES `agent_task_runs`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_agent_task_messages_run_seq` ON `agent_task_messages` (`project_id`,`run_id`,`seq`);--> statement-breakpoint
CREATE TABLE `agent_task_questions` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`task_id` text NOT NULL,
	`run_id` text,
	`text` text NOT NULL,
	`status` text NOT NULL,
	`asked_by_type` text NOT NULL,
	`asked_by_id` text NOT NULL,
	`asked_at` integer NOT NULL,
	`answer` text,
	`answered_by_type` text,
	`answered_by_id` text,
	`answered_at` integer,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`,`task_id`) REFERENCES `agent_tasks`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_agent_task_questions_task_asked` ON `agent_task_questions` (`project_id`,`task_id`,`asked_at`);--> statement-breakpoint
CREATE TABLE `agent_task_runs` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`task_id` text NOT NULL,
	`runner_id` text NOT NULL,
	`agent` text NOT NULL,
	`model` text,
	`reasoning_effort` text,
	`prompt` text NOT NULL,
	`resume_session_id` text,
	`status` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 3 NOT NULL,
	`lease_expires_at` integer,
	`cancel_requested_at` integer,
	`dispatched_at` integer,
	`started_at` integer,
	`completed_at` integer,
	`failure_reason` text,
	`result` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`,`task_id`) REFERENCES `agent_tasks`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`runner_id`) REFERENCES `task_runners`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_agent_task_runs_runner_status_created` ON `agent_task_runs` (`project_id`,`runner_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_agent_task_runs_task_created` ON `agent_task_runs` (`project_id`,`task_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `agent_task_watch_events` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`task_id` text NOT NULL,
	`watch_id` text NOT NULL,
	`provider` text NOT NULL,
	`kind` text NOT NULL,
	`repo` text NOT NULL,
	`number` integer NOT NULL,
	`action` text NOT NULL,
	`head_sha` text,
	`draft` integer,
	`actor` text,
	`actor_kind` text NOT NULL,
	`detail` text,
	`occurred_at` integer NOT NULL,
	`received_at` integer NOT NULL,
	`decision` text NOT NULL,
	`reason` text NOT NULL,
	`run_id` text,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`,`task_id`) REFERENCES `agent_tasks`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`watch_id`) REFERENCES `agent_task_watches`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_agent_task_watch_events_task_received` ON `agent_task_watch_events` (`project_id`,`task_id`,`received_at`);--> statement-breakpoint
CREATE TABLE `agent_task_watches` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`task_id` text NOT NULL,
	`provider` text NOT NULL,
	`kind` text NOT NULL,
	`repo` text NOT NULL,
	`number` integer NOT NULL,
	`status` text NOT NULL,
	`draft` integer,
	`head_sha` text,
	`last_event_at` integer,
	`fix_cycles` integer DEFAULT 0 NOT NULL,
	`comment_wakes` integer DEFAULT 0 NOT NULL,
	`paused_reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`,`task_id`) REFERENCES `agent_tasks`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_agent_task_watches_task_pull_request` ON `agent_task_watches` (`project_id`,`task_id`,`provider`,`kind`,`repo`,`number`);--> statement-breakpoint
CREATE INDEX `idx_agent_task_watches_pull_request` ON `agent_task_watches` (`project_id`,`provider`,`kind`,`repo`,`number`);--> statement-breakpoint
CREATE TABLE `agent_tasks` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`prompt` text NOT NULL,
	`context_refs` text DEFAULT '[]' NOT NULL,
	`source_folders` text NOT NULL,
	`stage` text NOT NULL,
	`wait_note` text,
	`created_by_type` text NOT NULL,
	`created_by_id` text NOT NULL,
	`accepted_at` integer,
	`accepted_by_type` text,
	`accepted_by_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`)
);
--> statement-breakpoint
CREATE INDEX `idx_agent_tasks_project_stage_updated` ON `agent_tasks` (`project_id`,`stage`,`updated_at`);--> statement-breakpoint
CREATE INDEX `idx_agent_tasks_project_updated` ON `agent_tasks` (`project_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `project_task_source_folders` (
	`project_id` text NOT NULL,
	`device_id` text NOT NULL,
	`folders` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `device_id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `task_runners` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`device_id` text NOT NULL,
	`device_name` text NOT NULL,
	`agent` text NOT NULL,
	`agent_version` text,
	`status` text DEFAULT 'online' NOT NULL,
	`capabilities` text DEFAULT '{"models":[]}' NOT NULL,
	`max_concurrent_tasks` integer DEFAULT 1 NOT NULL,
	`wake_seq` integer DEFAULT 0 NOT NULL,
	`last_seen_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_task_runners_project_device_agent` ON `task_runners` (`project_id`,`device_id`,`agent`);--> statement-breakpoint
CREATE INDEX `idx_task_runners_project_status` ON `task_runners` (`project_id`,`status`);--> statement-breakpoint
CREATE TABLE `question_answers` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`question_id` text NOT NULL,
	`answer` text NOT NULL,
	`mode` text NOT NULL,
	`evidence` text DEFAULT '[]' NOT NULL,
	`confidence` real,
	`answered_by_type` text NOT NULL,
	`answered_by_id` text NOT NULL,
	`answered_at` integer NOT NULL,
	`superseded` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`,`question_id`) REFERENCES `questions`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_question_answers_project_question` ON `question_answers` (`project_id`,`question_id`,`answered_at`);--> statement-breakpoint
CREATE TABLE `questions` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`origin` text NOT NULL,
	`origin_ref` text DEFAULT '{}' NOT NULL,
	`external_key` text,
	`prompt` text NOT NULL,
	`status` text NOT NULL,
	`context` text,
	`asked_by_type` text NOT NULL,
	`asked_by_id` text NOT NULL,
	`asked_at` integer NOT NULL,
	`answer` text,
	`answer_mode` text,
	`answer_evidence` text DEFAULT '[]' NOT NULL,
	`answer_confidence` real,
	`answered_by_type` text,
	`answered_by_id` text,
	`answered_at` integer,
	`escalation_reason` text,
	`escalation_detail` text,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_questions_project_external_key` ON `questions` (`project_id`,`external_key`);--> statement-breakpoint
CREATE INDEX `idx_questions_project_status_updated` ON `questions` (`project_id`,`status`,`updated_at`);--> statement-breakpoint
CREATE INDEX `idx_questions_project_asked` ON `questions` (`project_id`,`asked_at`);--> statement-breakpoint
CREATE TABLE `api_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`project_id` text NOT NULL,
	`capabilities` text NOT NULL,
	`hashed_secret_key` text NOT NULL,
	`display_secret_key` text NOT NULL,
	`note` text,
	`created_by_user_id` text,
	`created_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE cascade ON DELETE set null,
	FOREIGN KEY (`project_id`,`org_id`) REFERENCES `projects`(`id`,`org_id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_hashed_secret_key_unique` ON `api_keys` (`hashed_secret_key`);--> statement-breakpoint
CREATE INDEX `idx_api_keys_org` ON `api_keys` (`org_id`);--> statement-breakpoint
CREATE INDEX `idx_api_keys_project` ON `api_keys` (`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_id_project_org_unique` ON `api_keys` (`id`,`project_id`,`org_id`);--> statement-breakpoint
CREATE TABLE `dashboard_widgets` (
	`id` text NOT NULL,
	`dashboard_id` text NOT NULL,
	`project_id` text NOT NULL,
	`title` text NOT NULL,
	`kind` text NOT NULL,
	`layout` text DEFAULT '{"columnSpan":3,"rowSpan":1}' NOT NULL,
	`config` text NOT NULL,
	`position` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`dashboard_id`, `id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`dashboard_id`,`project_id`) REFERENCES `dashboards`(`id`,`project_id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_dashboard_widgets_project` ON `dashboard_widgets` (`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `dashboard_widgets_dashboard_position_unique` ON `dashboard_widgets` (`dashboard_id`,`position`);--> statement-breakpoint
CREATE TABLE `dashboards` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_dashboards_active_project_name` ON `dashboards` (`project_id`,`deleted_at`,`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `dashboards_id_project_unique` ON `dashboards` (`id`,`project_id`);--> statement-breakpoint
CREATE TABLE `organization_memberships` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "organization_memberships_role_check" CHECK("organization_memberships"."role" in ('OWNER', 'ADMIN', 'MEMBER', 'VIEWER'))
);
--> statement-breakpoint
CREATE INDEX `idx_organization_memberships_user_org` ON `organization_memberships` (`user_id`,`org_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `organization_memberships_org_user_unique` ON `organization_memberships` (`org_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `organizations` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'standard' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_organizations_active_slug_unique` ON `organizations` (`slug`) WHERE "organizations"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX `idx_organizations_deleted` ON `organizations` (`deleted_at`);--> statement-breakpoint
CREATE TABLE `project_memberships` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`project_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`org_id`) REFERENCES `projects`(`id`,`org_id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`org_id`,`user_id`) REFERENCES `organization_memberships`(`org_id`,`user_id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "project_memberships_role_check" CHECK("project_memberships"."role" in ('OWNER', 'ADMIN', 'MEMBER', 'VIEWER'))
);
--> statement-breakpoint
CREATE INDEX `idx_project_memberships_user_project` ON `project_memberships` (`user_id`,`project_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `project_memberships_project_user_unique` ON `project_memberships` (`project_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`raw_payload_retention_days` integer DEFAULT 30 NOT NULL,
	`archive_enabled` integer DEFAULT 1 NOT NULL,
	`default_dashboard_id` text,
	`activated_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_projects_org` ON `projects` (`org_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_projects_active_slug_unique` ON `projects` (`slug`) WHERE "projects"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX `idx_projects_deleted` ON `projects` (`deleted_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `projects_id_org_unique` ON `projects` (`id`,`org_id`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`name` text,
	`email_verified` integer,
	`session_valid_after` integer DEFAULT 0 NOT NULL,
	`image` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_users_email_lower_unique` ON `users` (lower("email"));--> statement-breakpoint
CREATE TABLE `auth_accounts` (
	`user_id` text NOT NULL,
	`type` text NOT NULL,
	`provider` text NOT NULL,
	`provider_account_id` text NOT NULL,
	`encrypted_refresh_token` text,
	`encrypted_access_token` text,
	`expires_at` integer,
	`token_type` text,
	`scope` text,
	`encrypted_id_token` text,
	`session_state` text,
	`encrypted_oauth_token_secret` text,
	`encrypted_oauth_token` text,
	`created_at` integer DEFAULT 0 NOT NULL,
	`updated_at` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`provider`, `provider_account_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_auth_accounts_user_id` ON `auth_accounts` (`user_id`);--> statement-breakpoint
CREATE TABLE `auth_email_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`email` text NOT NULL,
	`purpose` text NOT NULL,
	`token_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `auth_email_tokens_token_hash_unique` ON `auth_email_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `idx_auth_email_tokens_user_purpose` ON `auth_email_tokens` (`user_id`,`purpose`);--> statement-breakpoint
CREATE INDEX `idx_auth_email_tokens_expires` ON `auth_email_tokens` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_auth_email_tokens_consumed` ON `auth_email_tokens` (`consumed_at`);--> statement-breakpoint
CREATE TABLE `auth_password_credentials` (
	`user_id` text PRIMARY KEY NOT NULL,
	`password_hash` text NOT NULL,
	`password_salt` text NOT NULL,
	`password_iterations` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `organization_invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`email` text NOT NULL,
	`role` text NOT NULL,
	`token_hash` text NOT NULL,
	`invited_by_user_id` text,
	`accepted_by_user_id` text,
	`expires_at` integer NOT NULL,
	`accepted_at` integer,
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`invited_by_user_id`) REFERENCES `users`(`id`) ON UPDATE cascade ON DELETE set null,
	FOREIGN KEY (`accepted_by_user_id`) REFERENCES `users`(`id`) ON UPDATE cascade ON DELETE set null,
	CONSTRAINT "organization_invitations_role_check" CHECK("organization_invitations"."role" in ('OWNER', 'ADMIN', 'MEMBER', 'VIEWER'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_invitations_token_hash_unique` ON `organization_invitations` (`token_hash`);--> statement-breakpoint
CREATE INDEX `idx_organization_invitations_org` ON `organization_invitations` (`org_id`);--> statement-breakpoint
CREATE INDEX `idx_organization_invitations_email` ON `organization_invitations` (`email`);--> statement-breakpoint
CREATE INDEX `idx_organization_invitations_expires` ON `organization_invitations` (`expires_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_organization_invitations_pending_email_unique` ON `organization_invitations` (`org_id`,lower("email")) WHERE "organization_invitations"."accepted_at" IS NULL AND "organization_invitations"."revoked_at" IS NULL;--> statement-breakpoint
CREATE TABLE `user_access_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`access_token_hash` text NOT NULL,
	`access_token_issued_at` integer NOT NULL,
	`access_token_expires_at` integer NOT NULL,
	`refresh_token_hash` text NOT NULL,
	`previous_refresh_token_hash` text,
	`refresh_token_expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_access_grants_access_token_hash_unique` ON `user_access_grants` (`access_token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `user_access_grants_refresh_token_hash_unique` ON `user_access_grants` (`refresh_token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `user_access_grants_previous_refresh_token_hash_unique` ON `user_access_grants` (`previous_refresh_token_hash`);--> statement-breakpoint
CREATE INDEX `idx_user_access_grants_user` ON `user_access_grants` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_user_access_grants_access_expires` ON `user_access_grants` (`access_token_expires_at`);--> statement-breakpoint
CREATE INDEX `idx_user_access_grants_refresh_expires` ON `user_access_grants` (`refresh_token_expires_at`);--> statement-breakpoint
CREATE TABLE `user_authorization_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`code_hash` text NOT NULL,
	`user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`redirect_uri` text NOT NULL,
	`code_challenge` text NOT NULL,
	`default_project_id` text,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`default_project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_authorization_codes_code_hash_unique` ON `user_authorization_codes` (`code_hash`);--> statement-breakpoint
CREATE INDEX `idx_user_authorization_codes_user` ON `user_authorization_codes` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_user_authorization_codes_expires` ON `user_authorization_codes` (`expires_at`);--> statement-breakpoint
CREATE TABLE `project_integrations` (
	`project_id` text NOT NULL,
	`kind` text NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'configured' NOT NULL,
	`config_json` text DEFAULT '{}' NOT NULL,
	`encrypted_secret` text,
	`last_sync_at` integer,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `kind`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "project_integrations_status_check" CHECK("project_integrations"."status" in ('not_configured', 'configured', 'error'))
);
--> statement-breakpoint
CREATE INDEX `idx_project_integrations_enabled_updated` ON `project_integrations` (`enabled`,`updated_at`);--> statement-breakpoint
CREATE TABLE `project_gateway_settings` (
	`project_id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`config_json` text DEFAULT '{}' NOT NULL,
	`encrypted_secret` text,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `project_mcp_gateway_settings` (
	`project_id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `check_backfills` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`rule_id` text NOT NULL,
	`start_ms` integer NOT NULL,
	`end_ms` integer NOT NULL,
	`max_conversations` integer NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`scanned_conversations` integer DEFAULT 0 NOT NULL,
	`runs_created` integer DEFAULT 0 NOT NULL,
	`page` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	`error_message` text,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "check_backfills_status_check" CHECK("check_backfills"."status" in ('queued', 'running', 'completed', 'failed'))
);
--> statement-breakpoint
CREATE INDEX `idx_check_backfills_target` ON `check_backfills` (`project_id`,`rule_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `findings` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`cluster_fingerprint` text NOT NULL,
	`fingerprint_version` text NOT NULL,
	`title` text NOT NULL,
	`summary` text,
	`root_cause_summary` text,
	`suggested_fix` text,
	`evidence_json` text DEFAULT '[]' NOT NULL,
	`confidence` real NOT NULL,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`severity` text NOT NULL,
	`score` real NOT NULL,
	`regression_priority` integer DEFAULT 0 NOT NULL,
	`severity_rank` integer DEFAULT 0 NOT NULL,
	`impact_count` integer DEFAULT 0 NOT NULL,
	`update_revision` integer DEFAULT 0 NOT NULL,
	`stage` text,
	`category_key` text NOT NULL,
	`admission_source` text NOT NULL,
	`review_status` text DEFAULT 'unreviewed' NOT NULL,
	`dismissal_reason` text,
	`resolution_status` text DEFAULT 'unresolved' NOT NULL,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`check_anchor_json` text,
	`evidence_window_json` text NOT NULL,
	`analysis_revision` text NOT NULL,
	`evidence_snapshot_revision` text,
	`evidence_through_ms` integer NOT NULL,
	`reviewed_at` integer,
	`resolved_at` integer,
	`regressed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "findings_review_status_check" CHECK("findings"."review_status" in ('unreviewed', 'confirmed', 'dismissed')),
	CONSTRAINT "findings_resolution_status_check" CHECK("findings"."resolution_status" in ('unresolved', 'awaiting_verification', 'resolved', 'regressed')),
	CONSTRAINT "findings_severity_check" CHECK("findings"."severity" in ('critical', 'high', 'medium', 'low', 'info')),
	CONSTRAINT "findings_evidence_through_check" CHECK("findings"."evidence_through_ms" >= 0),
	CONSTRAINT "findings_admission_source_check" CHECK("findings"."admission_source" in ('deterministic', 'model'))
);
--> statement-breakpoint
CREATE INDEX `idx_findings_project_queue_rank` ON `findings` (`project_id`,`regression_priority`,`severity_rank`,`impact_count`,`last_seen_at`,`id`);--> statement-breakpoint
CREATE INDEX `idx_findings_project_lifecycle` ON `findings` (`project_id`,`review_status`,`resolution_status`,`last_seen_at`);--> statement-breakpoint
CREATE INDEX `idx_findings_project_stage` ON `findings` (`project_id`,`stage`,`last_seen_at`);--> statement-breakpoint
CREATE INDEX `idx_findings_project_category_key` ON `findings` (`project_id`,`category_key`,`last_seen_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `findings_project_cluster_fingerprint_unique` ON `findings` (`project_id`,`cluster_fingerprint`);--> statement-breakpoint
CREATE TABLE `finding_conversations` (
	`project_id` text NOT NULL,
	`finding_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`latest_trace_id` text,
	`detection_timestamps_json` text DEFAULT '[]' NOT NULL,
	`trimmed_detection_count` integer DEFAULT 0 NOT NULL,
	`last_detected_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `finding_id`, `conversation_id`),
	FOREIGN KEY (`project_id`,`finding_id`) REFERENCES `findings`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_finding_conversations_recent` ON `finding_conversations` (`project_id`,`finding_id`,`last_detected_at`);--> statement-breakpoint
CREATE TABLE `finding_observation_relations` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`analysis_revision` text NOT NULL,
	`root_finding_id` text NOT NULL,
	`symptom_finding_id` text NOT NULL,
	`root_observation_fingerprint` text NOT NULL,
	`symptom_observation_fingerprint` text NOT NULL,
	`confidence` real NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`,`root_finding_id`) REFERENCES `findings`(`project_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`,`symptom_finding_id`) REFERENCES `findings`(`project_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_finding_observation_relations_root` ON `finding_observation_relations` (`project_id`,`root_finding_id`,`analysis_revision`);--> statement-breakpoint
CREATE INDEX `idx_finding_observation_relations_symptom` ON `finding_observation_relations` (`project_id`,`symptom_finding_id`,`analysis_revision`);--> statement-breakpoint
CREATE UNIQUE INDEX `finding_observation_relations_unique` ON `finding_observation_relations` (`project_id`,`conversation_id`,`analysis_revision`,`root_observation_fingerprint`,`symptom_observation_fingerprint`);--> statement-breakpoint
CREATE TABLE `finding_review_history` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`finding_id` text NOT NULL,
	`review_status` text NOT NULL,
	`dismissal_reason` text,
	`note` text,
	`reviewed_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`,`finding_id`) REFERENCES `findings`(`project_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_finding_review_history_finding` ON `finding_review_history` (`project_id`,`finding_id`,`reviewed_at`);--> statement-breakpoint
CREATE TABLE `finding_handoffs` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`finding_id` text NOT NULL,
	`provider` text NOT NULL,
	`destination_json` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`work_item_id` text,
	`replaces_work_item_id` text,
	`last_error` text,
	`claim_token` text,
	`claim_expires_at` integer,
	`is_current` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`,`finding_id`) REFERENCES `findings`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "finding_handoffs_provider_check" CHECK("finding_handoffs"."provider" in ('github', 'gitlab', 'linear', 'jira')),
	CONSTRAINT "finding_handoffs_status_check" CHECK("finding_handoffs"."status" in ('pending', 'failed', 'completed')),
	CONSTRAINT "finding_handoffs_claim_shape_check" CHECK(("finding_handoffs"."claim_token" is null and "finding_handoffs"."claim_expires_at" is null)
        or ("finding_handoffs"."claim_token" is not null and "finding_handoffs"."claim_expires_at" is not null)),
	CONSTRAINT "finding_handoffs_completion_shape_check" CHECK(("finding_handoffs"."status" = 'completed' and "finding_handoffs"."work_item_id" is not null)
        or ("finding_handoffs"."status" != 'completed' and "finding_handoffs"."work_item_id" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `finding_handoffs_current_finding_unique` ON `finding_handoffs` (`project_id`,`finding_id`) WHERE "finding_handoffs"."is_current" = 1;--> statement-breakpoint
CREATE INDEX `idx_finding_handoffs_finding` ON `finding_handoffs` (`project_id`,`finding_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `finding_work_items` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`handoff_id` text NOT NULL,
	`finding_id` text NOT NULL,
	`provider` text NOT NULL,
	`destination_json` text DEFAULT '{}' NOT NULL,
	`external_id` text NOT NULL,
	`external_key` text NOT NULL,
	`url` text NOT NULL,
	`status` text NOT NULL,
	`native_status_id` text,
	`native_status_name` text,
	`sync_status` text DEFAULT 'synced' NOT NULL,
	`remote_updated_at` integer,
	`last_synced_at` integer NOT NULL,
	`last_error` text,
	`is_primary` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`,`handoff_id`) REFERENCES `finding_handoffs`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`finding_id`) REFERENCES `findings`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "finding_work_items_provider_check" CHECK("finding_work_items"."provider" in ('github', 'gitlab', 'linear', 'jira')),
	CONSTRAINT "finding_work_items_status_check" CHECK("finding_work_items"."status" in ('todo', 'doing', 'done', 'canceled', 'unknown')),
	CONSTRAINT "finding_work_items_sync_status_check" CHECK("finding_work_items"."sync_status" in ('synced', 'error'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `finding_work_items_primary_finding_unique` ON `finding_work_items` (`project_id`,`finding_id`) WHERE "finding_work_items"."is_primary" = 1;--> statement-breakpoint
CREATE UNIQUE INDEX `finding_work_items_external_unique` ON `finding_work_items` (`project_id`,`provider`,`external_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `finding_work_items_handoff_unique` ON `finding_work_items` (`project_id`,`handoff_id`);--> statement-breakpoint
CREATE INDEX `idx_finding_work_items_finding` ON `finding_work_items` (`project_id`,`finding_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_finding_work_items_sync` ON `finding_work_items` (`project_id`,`is_primary`,`sync_status`,`last_synced_at`);--> statement-breakpoint
CREATE TABLE `rule_family_settings` (
	`project_id` text NOT NULL,
	`owner` text NOT NULL,
	`settings_json` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `owner`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `rules` (
	`id` text NOT NULL,
	`project_id` text NOT NULL,
	`owner` text NOT NULL,
	`binding_id` text NOT NULL,
	`rule_key` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`rule_json` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_rules_project_owner` ON `rules` (`project_id`,`owner`);--> statement-breakpoint
CREATE UNIQUE INDEX `rules_project_owner_key_unique` ON `rules` (`project_id`,`owner`,`rule_key`);--> statement-breakpoint
CREATE TABLE `memories` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`kind` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`pinned` integer DEFAULT false NOT NULL,
	`title` text,
	`content` text NOT NULL,
	`topics_json` text DEFAULT '[]' NOT NULL,
	`fingerprint` text NOT NULL,
	`citations_json` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "memories_kind_check" CHECK("memories"."kind" in ('user_preference', 'project_convention', 'architecture_decision', 'environment_fact', 'workflow')),
	CONSTRAINT "memories_status_check" CHECK("memories"."status" in ('active', 'archived'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `memories_project_fingerprint_unique` ON `memories` (`project_id`,`fingerprint`);--> statement-breakpoint
CREATE INDEX `idx_memories_project_status` ON `memories` (`project_id`,`status`,`updated_at`);--> statement-breakpoint
CREATE TABLE `organization_telemetry_retention_states` (
	`organization_id` text PRIMARY KEY NOT NULL,
	`mutation_version` integer DEFAULT 0 NOT NULL,
	`completed_mutation_version` integer DEFAULT 0 NOT NULL,
	`completed_cutoff_date` text,
	`completed_at` integer,
	`lease_cutoff_date` text,
	`lease_mutation_version` integer,
	`lease_owner` text,
	`lease_expires_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "organization_telemetry_retention_states_lease_shape_check" CHECK((
        "organization_telemetry_retention_states"."lease_cutoff_date" IS NULL
        AND "organization_telemetry_retention_states"."lease_mutation_version" IS NULL
        AND "organization_telemetry_retention_states"."lease_owner" IS NULL
        AND "organization_telemetry_retention_states"."lease_expires_at" IS NULL
      ) OR (
        "organization_telemetry_retention_states"."lease_cutoff_date" IS NOT NULL
        AND "organization_telemetry_retention_states"."lease_mutation_version" IS NOT NULL
        AND "organization_telemetry_retention_states"."lease_owner" IS NOT NULL
        AND "organization_telemetry_retention_states"."lease_expires_at" IS NOT NULL
      )),
	CONSTRAINT "organization_telemetry_retention_states_completion_shape_check" CHECK((
        "organization_telemetry_retention_states"."completed_cutoff_date" IS NULL
        AND "organization_telemetry_retention_states"."completed_at" IS NULL
      ) OR (
        "organization_telemetry_retention_states"."completed_cutoff_date" IS NOT NULL
        AND "organization_telemetry_retention_states"."completed_at" IS NOT NULL
      )),
	CONSTRAINT "organization_telemetry_retention_states_mutation_version_check" CHECK("organization_telemetry_retention_states"."mutation_version" >= "organization_telemetry_retention_states"."completed_mutation_version"
        AND "organization_telemetry_retention_states"."completed_mutation_version" >= 0)
);
--> statement-breakpoint
CREATE TABLE `gateway_usage_policies` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`project_id` text,
	`api_key_id` text,
	`model` text,
	`metric` text NOT NULL,
	`mode` text NOT NULL,
	`limit_units` integer,
	`limit_usd_nanos` integer,
	`window_policy` text NOT NULL,
	`custom_window_seconds` integer,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`org_id`) REFERENCES `projects`(`id`,`org_id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`api_key_id`,`project_id`,`org_id`) REFERENCES `api_keys`(`id`,`project_id`,`org_id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "gateway_usage_policies_scope_shape_check" CHECK(("gateway_usage_policies"."api_key_id" IS NULL OR "gateway_usage_policies"."project_id" IS NOT NULL)),
	CONSTRAINT "gateway_usage_policies_metric_check" CHECK("gateway_usage_policies"."metric" in ('requests', 'tokens', 'cost_usd')),
	CONSTRAINT "gateway_usage_policies_mode_check" CHECK("gateway_usage_policies"."mode" in ('rate_limit', 'budget')),
	CONSTRAINT "gateway_usage_policies_window_policy_check" CHECK("gateway_usage_policies"."window_policy" in ('minute', 'hour', 'day', 'week', 'month', 'quarter', 'year', 'custom', 'lifetime')),
	CONSTRAINT "gateway_usage_policies_limit_check" CHECK((
        ("gateway_usage_policies"."metric" = 'cost_usd' AND "gateway_usage_policies"."limit_usd_nanos" IS NOT NULL AND "gateway_usage_policies"."limit_units" IS NULL AND "gateway_usage_policies"."limit_usd_nanos" >= 0)
        OR
        ("gateway_usage_policies"."metric" != 'cost_usd' AND "gateway_usage_policies"."limit_units" IS NOT NULL AND "gateway_usage_policies"."limit_usd_nanos" IS NULL AND "gateway_usage_policies"."limit_units" >= 0)
      )),
	CONSTRAINT "gateway_usage_policies_custom_window_check" CHECK(("gateway_usage_policies"."window_policy" != 'custom' OR "gateway_usage_policies"."custom_window_seconds" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `idx_gateway_usage_policies_lookup` ON `gateway_usage_policies` (`org_id`,`project_id`,`api_key_id`,`enabled`,`deleted_at`);--> statement-breakpoint
CREATE INDEX `idx_gateway_usage_policies_active_match` ON `gateway_usage_policies` (`org_id`,`enabled`,`deleted_at`,`project_id`,`api_key_id`,`model`);--> statement-breakpoint
CREATE TABLE `gateway_provider_credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`project_id` text NOT NULL,
	`key_id` text NOT NULL,
	`label` text,
	`encrypted_secret` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`key_id`) REFERENCES `gateway_provider_keys`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`org_id`) REFERENCES `projects`(`id`,`org_id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_gateway_provider_credentials_key` ON `gateway_provider_credentials` (`key_id`);--> statement-breakpoint
CREATE INDEX `idx_gateway_provider_credentials_project_enabled` ON `gateway_provider_credentials` (`project_id`,`enabled`);--> statement-breakpoint
CREATE TABLE `gateway_provider_key_model_bindings` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`project_id` text NOT NULL,
	`key_id` text NOT NULL,
	`gateway_model_id` text NOT NULL,
	`normalized_gateway_model_id` text NOT NULL,
	`upstream_model_id` text NOT NULL,
	`normalized_upstream_model_id` text NOT NULL,
	`endpoint_types_json` text DEFAULT '[]' NOT NULL,
	`features_json` text DEFAULT '[]' NOT NULL,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`context_window` integer,
	`max_output_tokens` integer,
	`pricing_profile_id` text,
	`last_synced_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`key_id`) REFERENCES `gateway_provider_keys`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`org_id`) REFERENCES `projects`(`id`,`org_id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "gateway_provider_key_model_bindings_source_check" CHECK("gateway_provider_key_model_bindings"."source" in ('manual', 'upstream_sync', 'preset_manifest'))
);
--> statement-breakpoint
CREATE INDEX `idx_gateway_provider_key_model_bindings_key` ON `gateway_provider_key_model_bindings` (`key_id`);--> statement-breakpoint
CREATE INDEX `idx_gateway_provider_key_model_bindings_project_gateway_model` ON `gateway_provider_key_model_bindings` (`project_id`,`normalized_gateway_model_id`);--> statement-breakpoint
CREATE INDEX `idx_gateway_provider_key_model_bindings_project_upstream_model` ON `gateway_provider_key_model_bindings` (`project_id`,`normalized_upstream_model_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_gateway_provider_key_model_bindings_key_gateway` ON `gateway_provider_key_model_bindings` (`key_id`,`normalized_gateway_model_id`);--> statement-breakpoint
CREATE TABLE `gateway_provider_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`project_id` text NOT NULL,
	`provider` text NOT NULL,
	`driver_id` text NOT NULL,
	`provider_kind` text DEFAULT 'preset' NOT NULL,
	`display_name` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`base_url` text,
	`endpoint_config_json` text,
	`auth_scheme_json` text,
	`auth_type` text DEFAULT 'byok' NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`timeout_ms` integer,
	`fallback_policy_json` text,
	`retry_policy_json` text,
	`circuit_breaker_policy_json` text,
	`header_overrides_json` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`org_id`) REFERENCES `projects`(`id`,`org_id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "gateway_provider_keys_auth_type_check" CHECK("gateway_provider_keys"."auth_type" = 'byok'),
	CONSTRAINT "gateway_provider_keys_provider_kind_check" CHECK("gateway_provider_keys"."provider_kind" in ('preset', 'custom'))
);
--> statement-breakpoint
CREATE INDEX `idx_gateway_provider_keys_project_provider` ON `gateway_provider_keys` (`project_id`,`provider`);--> statement-breakpoint
CREATE INDEX `idx_gateway_provider_keys_project_enabled` ON `gateway_provider_keys` (`project_id`,`enabled`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_gateway_provider_keys_project_key_unique` ON `gateway_provider_keys` (`project_id`,`id`);--> statement-breakpoint
CREATE TABLE `model_pricing_definitions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`project_id` text NOT NULL,
	`provider_id` text,
	`model_id` text NOT NULL,
	`normalized_model_id` text NOT NULL,
	`source` text NOT NULL,
	`base_model_price_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`org_id`) REFERENCES `projects`(`id`,`org_id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "model_pricing_definitions_source_check" CHECK("model_pricing_definitions"."source" in ('project_override', 'project_custom')),
	CONSTRAINT "model_pricing_definitions_custom_provider_check" CHECK("model_pricing_definitions"."source" <> 'project_custom' OR "model_pricing_definitions"."provider_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX `idx_model_pricing_definitions_project_provider_id` ON `model_pricing_definitions` (`project_id`,`provider_id`);--> statement-breakpoint
CREATE INDEX `idx_model_pricing_definitions_project_model_id` ON `model_pricing_definitions` (`project_id`,`normalized_model_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_model_pricing_definitions_project_base_unique` ON `model_pricing_definitions` (`project_id`,`base_model_price_id`) WHERE "model_pricing_definitions"."base_model_price_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_model_pricing_definitions_project_provider_model_unique` ON `model_pricing_definitions` (`project_id`,`provider_id`,`normalized_model_id`);--> statement-breakpoint
CREATE TABLE `model_pricing_prices` (
	`id` text PRIMARY KEY NOT NULL,
	`tier_id` text NOT NULL,
	`usage_type` text NOT NULL,
	`price_usd_nanos` integer NOT NULL,
	FOREIGN KEY (`tier_id`) REFERENCES `model_pricing_tiers`(`id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "model_pricing_prices_price_check" CHECK("model_pricing_prices"."price_usd_nanos" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_model_pricing_prices_tier_usage` ON `model_pricing_prices` (`tier_id`,`usage_type`);--> statement-breakpoint
CREATE TABLE `model_pricing_tiers` (
	`id` text PRIMARY KEY NOT NULL,
	`definition_id` text NOT NULL,
	`name` text NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`conditions_json` text DEFAULT '[]' NOT NULL,
	FOREIGN KEY (`definition_id`) REFERENCES `model_pricing_definitions`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_model_pricing_tiers_definition_priority` ON `model_pricing_tiers` (`definition_id`,`priority`) WHERE "model_pricing_tiers"."is_default" = 0;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_model_pricing_tiers_definition_name` ON `model_pricing_tiers` (`definition_id`,`name`);--> statement-breakpoint
CREATE TABLE `agent_execution_events` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`execution_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`kind` text NOT NULL,
	`payload` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`,`execution_id`) REFERENCES `agent_executions`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_agent_execution_events_sequence_unique` ON `agent_execution_events` (`project_id`,`execution_id`,`sequence`);--> statement-breakpoint
CREATE TABLE `agent_executions` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`agent_id` text NOT NULL,
	`status` text NOT NULL,
	`snapshot` text NOT NULL,
	`metrics` text NOT NULL,
	`final_output` text,
	`error` text,
	`created_at` integer NOT NULL,
	`started_at` integer,
	`completed_at` integer,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`,`agent_id`) REFERENCES `playground_agents`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_agent_executions_project_agent_created` ON `agent_executions` (`project_id`,`agent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_agent_executions_project_status` ON `agent_executions` (`project_id`,`status`);--> statement-breakpoint
CREATE TABLE `playground_agents` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`playground_id` text NOT NULL,
	`model` text NOT NULL,
	`request` text DEFAULT '{"messages":[],"params":{}}' NOT NULL,
	`execution_limits` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`,`playground_id`) REFERENCES `playgrounds`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_playground_agents_project_playground` ON `playground_agents` (`project_id`,`playground_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_playground_agents_project_model` ON `playground_agents` (`project_id`,`model`);--> statement-breakpoint
CREATE TABLE `playgrounds` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`enabled_tools` text DEFAULT '["web_search"]' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_playgrounds_project_updated` ON `playgrounds` (`project_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `mcp_access_policies` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`project_id` text NOT NULL,
	`effect` text NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`principal_kind` text NOT NULL,
	`principal_ref` text NOT NULL,
	`scope_server_ids_json` text,
	`scope_tool_names_json` text,
	`actions_json` text DEFAULT '[]' NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`org_id`) REFERENCES `projects`(`id`,`org_id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "mcp_access_policies_effect_check" CHECK("mcp_access_policies"."effect" in ('allow', 'deny')),
	CONSTRAINT "mcp_access_policies_principal_kind_check" CHECK("mcp_access_policies"."principal_kind" in ('user', 'api_key'))
);
--> statement-breakpoint
CREATE INDEX `idx_mcp_access_policies_project_principal` ON `mcp_access_policies` (`project_id`,`principal_kind`,`principal_ref`);--> statement-breakpoint
CREATE TABLE `mcp_credential_audit_events` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`project_id` text NOT NULL,
	`server_id` text NOT NULL,
	`credential_id` text,
	`actor_kind` text NOT NULL,
	`actor_ref` text NOT NULL,
	`action` text NOT NULL,
	`outcome` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`org_id`) REFERENCES `projects`(`id`,`org_id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "mcp_credential_audit_actor_kind_check" CHECK("mcp_credential_audit_events"."actor_kind" in ('user', 'api_key', 'system')),
	CONSTRAINT "mcp_credential_audit_action_check" CHECK("mcp_credential_audit_events"."action" in ('credential_created','credential_tested','credential_test_failed','credential_promoted','credential_paused','credential_resumed','credential_rotated','credential_revoked')),
	CONSTRAINT "mcp_credential_audit_outcome_check" CHECK("mcp_credential_audit_events"."outcome" in ('succeeded', 'failed'))
);
--> statement-breakpoint
CREATE INDEX `idx_mcp_credential_audit_project_server` ON `mcp_credential_audit_events` (`project_id`,`server_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `mcp_revisions` (
	`project_id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`policy_version` integer DEFAULT 1 NOT NULL,
	`catalog_version` integer DEFAULT 1 NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_mcp_revisions_org` ON `mcp_revisions` (`org_id`);--> statement-breakpoint
CREATE TABLE `mcp_server_credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`project_id` text NOT NULL,
	`server_id` text NOT NULL,
	`label` text,
	`kind` text DEFAULT 'static_secret' NOT NULL,
	`auth_method` text NOT NULL,
	`role` text DEFAULT 'backup' NOT NULL,
	`encrypted_secret` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`secret_version` integer DEFAULT 1 NOT NULL,
	`last_verified_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`server_id`) REFERENCES `mcp_servers`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`org_id`) REFERENCES `projects`(`id`,`org_id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "mcp_server_credentials_kind_check" CHECK("mcp_server_credentials"."kind" in ('static_secret', 'oauth2')),
	CONSTRAINT "mcp_server_credentials_auth_method_check" CHECK("mcp_server_credentials"."auth_method" in ('authorization_bearer', 'x_api_key')),
	CONSTRAINT "mcp_server_credentials_role_check" CHECK("mcp_server_credentials"."role" in ('primary', 'backup'))
);
--> statement-breakpoint
CREATE INDEX `idx_mcp_server_credentials_server` ON `mcp_server_credentials` (`server_id`);--> statement-breakpoint
CREATE INDEX `idx_mcp_server_credentials_project_enabled` ON `mcp_server_credentials` (`project_id`,`enabled`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_mcp_server_credentials_one_primary` ON `mcp_server_credentials` (`server_id`) WHERE "mcp_server_credentials"."role" = 'primary' AND "mcp_server_credentials"."enabled" = 1 AND "mcp_server_credentials"."deleted_at" IS NULL;--> statement-breakpoint
CREATE TABLE `mcp_servers` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`project_id` text NOT NULL,
	`display_name` text NOT NULL,
	`source_kind` text NOT NULL,
	`base_url` text,
	`openapi_spec_json` text,
	`enabled` integer DEFAULT true NOT NULL,
	`connection_status` text DEFAULT 'unknown' NOT NULL,
	`auth_status` text DEFAULT 'not_required' NOT NULL,
	`last_ping_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`org_id`) REFERENCES `projects`(`id`,`org_id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "mcp_servers_source_kind_check" CHECK("mcp_servers"."source_kind" in ('mcp', 'openapi')),
	CONSTRAINT "mcp_servers_connection_status_check" CHECK("mcp_servers"."connection_status" in ('unknown', 'reachable', 'unreachable', 'disabled')),
	CONSTRAINT "mcp_servers_auth_status_check" CHECK("mcp_servers"."auth_status" in ('not_required', 'missing', 'active', 'invalid', 'revoked'))
);
--> statement-breakpoint
CREATE INDEX `idx_mcp_servers_project_enabled` ON `mcp_servers` (`project_id`,`enabled`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_mcp_servers_project_server_unique` ON `mcp_servers` (`project_id`,`id`);--> statement-breakpoint
CREATE TABLE `mcp_tools` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`project_id` text NOT NULL,
	`server_id` text NOT NULL,
	`normalized_tool_name` text NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`input_schema_json` text DEFAULT '{}' NOT NULL,
	`http_method` text,
	`http_path` text,
	`publish_state` text DEFAULT 'draft' NOT NULL,
	`catalog_version` integer DEFAULT 1 NOT NULL,
	`last_synced_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`server_id`) REFERENCES `mcp_servers`(`project_id`,`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`project_id`,`org_id`) REFERENCES `projects`(`id`,`org_id`) ON UPDATE cascade ON DELETE cascade,
	CONSTRAINT "mcp_tools_publish_state_check" CHECK("mcp_tools"."publish_state" in ('draft', 'published', 'deprecated', 'archived'))
);
--> statement-breakpoint
CREATE INDEX `idx_mcp_tools_server` ON `mcp_tools` (`server_id`);--> statement-breakpoint
CREATE INDEX `idx_mcp_tools_project_publish` ON `mcp_tools` (`project_id`,`publish_state`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_mcp_tools_project_tool_unique` ON `mcp_tools` (`project_id`,`normalized_tool_name`) WHERE "mcp_tools"."deleted_at" IS NULL;--> statement-breakpoint
CREATE TABLE `webhook_deliveries` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`endpoint_id` text NOT NULL,
	`event_id` text NOT NULL,
	`event_type` text NOT NULL,
	`payload_json` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`last_status_code` integer,
	`last_error` text,
	`delivered_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_webhook_deliveries_due` ON `webhook_deliveries` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `idx_webhook_deliveries_endpoint` ON `webhook_deliveries` (`project_id`,`endpoint_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `webhook_deliveries_endpoint_event_unique` ON `webhook_deliveries` (`project_id`,`endpoint_id`,`event_id`);--> statement-breakpoint
CREATE TABLE `webhook_endpoints` (
	`project_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`signing_secret_encrypted` text NOT NULL,
	`events_json` text DEFAULT '[]' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`last_tested_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`project_id`, `id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_webhook_endpoints_project_enabled` ON `webhook_endpoints` (`project_id`,`enabled`);