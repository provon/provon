CREATE TABLE `disabled_agent_providers` (
	`organization_id` text NOT NULL,
	`agent` text NOT NULL,
	PRIMARY KEY(`organization_id`, `agent`),
	FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON UPDATE cascade ON DELETE cascade
);
