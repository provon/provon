-- Update the previously seeded default only when it still has its original identity and order.
CREATE TABLE _overview_dashboard_upgrade AS
SELECT d.id, d.project_id, d.created_at
FROM dashboards AS d
JOIN projects AS p ON p.id = d.project_id AND p.default_dashboard_id = d.id
WHERE p.deleted_at IS NULL
  AND d.deleted_at IS NULL
  AND d.name = 'Overview'
  AND d.description = 'Your project''s system map, sessions, failures, and spend at a glance.'
  AND d.updated_at = d.created_at
  AND (SELECT count(*) FROM dashboard_widgets AS w WHERE w.dashboard_id = d.id) = 8
  AND NOT EXISTS (
    SELECT 1 FROM dashboard_widgets AS w
    WHERE w.dashboard_id = d.id
      AND (w.updated_at <> d.created_at OR w.position <> CASE w.id
        WHEN 'system-topology' THEN 0
        WHEN 'failed-sessions-kpi' THEN 1
        WHEN 'sessions' THEN 2
        WHEN 'cost' THEN 3
        WHEN 'failing-agents' THEN 4
        WHEN 'tool-calls' THEN 5
        WHEN 'traffic-failures' THEN 6
        WHEN 'p95-latency' THEN 7
        ELSE -1
      END)
  );
--> statement-breakpoint
DELETE FROM dashboard_widgets WHERE dashboard_id IN (SELECT id FROM _overview_dashboard_upgrade);
--> statement-breakpoint
WITH cards(kind, title, layout, position) AS (VALUES
  ('task-handoffs', 'Needs your attention', '{"columnSpan":12,"rowSpan":1}', 0),
  ('agent-spend', 'Spend by agent', '{"columnSpan":12,"rowSpan":2}', 1),
  ('usage-activity', 'Usage activity', '{"columnSpan":12,"rowSpan":2}', 2),
  ('hourly-usage', 'Hourly token usage', '{"columnSpan":12,"rowSpan":2}', 3)
)
INSERT INTO dashboard_widgets (id, dashboard_id, project_id, title, kind, layout, config, position, created_at, updated_at)
SELECT kind, d.id, d.project_id, title, kind, layout, '{}', position, d.created_at, d.created_at
FROM _overview_dashboard_upgrade AS d CROSS JOIN cards;
--> statement-breakpoint
UPDATE dashboards
SET description = 'Task handoffs, agent spend, and usage for this project.'
WHERE id IN (SELECT id FROM _overview_dashboard_upgrade);
--> statement-breakpoint
DROP TABLE _overview_dashboard_upgrade;
