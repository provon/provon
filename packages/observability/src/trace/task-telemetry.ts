/**
 * Shared span attributes and process environment keys that bind telemetry to a
 * dispatched task run.
 *
 * A task run sets the environment keys on the agent process it launches; hook
 * reporters and in-process plugins stamp the attributes on the run's own spans
 * so task telemetry resolves by exact `task_run_id` instead of searching
 * conversation ids by substring. Session-wide aggregate spans shared by
 * resumed runs stay untagged.
 */
export const TASK_ID_ATTRIBUTE = 'provon.task.id';
export const TASK_RUN_ID_ATTRIBUTE = 'provon.task.run.id';

export const TASK_ID_ENV = 'PROVON_TASK_ID';
export const TASK_RUN_ID_ENV = 'PROVON_TASK_RUN_ID';
/** JSON trace-target override supplied by the task runner for its agent process. */
export const TASK_TRACE_CONFIG_ENV = 'PROVON_TASK_TRACE_CONFIG';

export function taskTraceConfigFromEnv(
  env: Record<string, string | undefined>,
): (Record<string, unknown> & { project_id: string }) | undefined {
  const raw = env[TASK_TRACE_CONFIG_ENV];
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const config = parsed as Record<string, unknown>;
    const projectId = typeof config.project_id === 'string' ? config.project_id.trim() : '';
    if (projectId) return { ...config, project_id: projectId };
  } catch {
    return undefined;
  }
}

export function taskRunSpanAttributes(task: {
  taskId?: string | null;
  runId?: string | null;
}): Record<string, string> {
  const taskId = task.taskId?.trim();
  const runId = task.runId?.trim();
  return {
    ...(taskId ? { [TASK_ID_ATTRIBUTE]: taskId } : {}),
    ...(runId ? { [TASK_RUN_ID_ATTRIBUTE]: runId } : {}),
  };
}

export function taskRunAttributesFromEnv(
  env: Record<string, string | undefined>,
): Record<string, string> {
  return taskRunSpanAttributes({ taskId: env[TASK_ID_ENV], runId: env[TASK_RUN_ID_ENV] });
}

export function taskIdsFromSpans(
  spans: ReadonlyArray<{ attributes: Record<string, unknown> }>,
): string[] {
  const ids = new Set<string>();
  for (const span of spans) {
    const value = span.attributes[TASK_ID_ATTRIBUTE];
    if (typeof value === 'string' && value.trim()) ids.add(value.trim());
  }
  return [...ids].sort();
}
