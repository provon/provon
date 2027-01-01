UPDATE dashboards
SET description = 'Agent spend and usage for this project.'
WHERE description = 'Task handoffs, agent spend, and usage for this project.'
  AND EXISTS (
    SELECT 1 FROM dashboard_widgets AS w
    WHERE w.dashboard_id = dashboards.id AND w.kind = 'task-handoffs'
  );
--> statement-breakpoint
DELETE FROM dashboard_widgets WHERE kind = 'task-handoffs';
