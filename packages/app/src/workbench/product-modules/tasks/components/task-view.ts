import {
  agentTaskStatusGroup,
  type TaskRunnerView,
  type AgentTaskQuestion,
  type AgentTaskRun,
  type AgentTaskRunStatus,
  type AgentTaskStage,
  type AgentTaskStatusGroup,
  type AgentTaskView,
  type TaskAttention,
} from '@provon/tasks/tasks';

export const AGENT_TASK_STAGE_LABELS: Record<AgentTaskStage, string> = {
  queued: 'Queued',
  working: 'Working',
  needs_input: 'Needs input',
  review: 'In review',
  accepted: 'Accepted',
  canceled: 'Canceled',
};

export const AGENT_TASK_STATUS_LABELS: Record<AgentTaskStatusGroup, string> = {
  queued: 'Queued',
  in_progress: 'Working',
  needs_input: 'Needs input',
  review: 'In review',
  closed: 'Closed',
};

/** List status label: closed tasks keep their outcome, queued tasks share one bucket. */
export function agentTaskStatusLabel(stage: AgentTaskStage): string {
  if (stage === 'accepted') return AGENT_TASK_STAGE_LABELS.accepted;
  if (stage === 'canceled') return AGENT_TASK_STAGE_LABELS.canceled;
  return AGENT_TASK_STATUS_LABELS[agentTaskStatusGroup(stage)];
}

export const AGENT_TASK_RUN_STATUS_LABELS: Record<AgentTaskRunStatus, string> = {
  queued: 'Queued',
  dispatched: 'Dispatched',
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Canceled',
};

export type TaskStageBadgeVariant = 'secondary' | 'info' | 'success' | 'destructive' | 'warning';

export function agentTaskStageTone(stage: AgentTaskStage): TaskStageBadgeVariant {
  switch (agentTaskStatusGroup(stage)) {
    case 'queued':
      return 'secondary';
    case 'in_progress':
      return 'info';
    case 'needs_input':
      return 'destructive';
    case 'review':
      return 'warning';
    case 'closed':
      return stage === 'accepted' ? 'success' : 'secondary';
  }
}

export function isClosedAgentTaskStage(stage: AgentTaskStage): boolean {
  return stage === 'accepted' || stage === 'canceled';
}

export interface AgentTaskDisplayStatus {
  label: string;
  tone: TaskStageBadgeVariant;
}

/**
 * The short status a task list or detail header shows: the stage, refined by
 * whether the task is waiting on an answer, a failed run, or an offline runner.
 */
export function agentTaskDisplayStatus(
  task: Pick<AgentTaskView, 'stage'> & {
    latest_run?: Pick<AgentTaskRun, 'status' | 'failure_reason' | 'cancel_requested_at'> | null;
    open_question?: Pick<AgentTaskQuestion, 'id'> | null;
    attention?: Pick<TaskAttention, 'kind'> | null;
  },
): AgentTaskDisplayStatus {
  const run = task.latest_run ?? null;
  if (
    isAgentTaskCanceling({
      stage: task.stage,
      latest_run: run ? { cancel_requested_at: run.cancel_requested_at } : null,
    })
  ) {
    return { label: 'Canceling', tone: 'secondary' };
  }
  switch (task.stage) {
    case 'queued':
      return task.attention?.kind === 'reconnect'
        ? { label: 'Waiting for runner', tone: 'warning' }
        : { label: 'Queued', tone: 'secondary' };
    case 'working':
      return task.attention?.kind === 'reconnect'
        ? { label: 'Waiting for runner', tone: 'warning' }
        : { label: 'Working', tone: 'info' };
    case 'needs_input':
      if (task.open_question) return { label: 'Needs answer', tone: 'warning' };
      if (run?.status === 'failed') return { label: 'Failed', tone: 'destructive' };
      return { label: 'Needs input', tone: 'warning' };
    case 'review':
      return { label: 'In review', tone: 'warning' };
    case 'accepted':
      return { label: 'Accepted', tone: 'success' };
    case 'canceled':
      return { label: 'Canceled', tone: 'secondary' };
  }
}

/** Text color class matching a task display tone. */
export function agentTaskDisplayToneClass(tone: TaskStageBadgeVariant): string {
  switch (tone) {
    case 'info':
      return 'text-info';
    case 'warning':
      return 'text-warning';
    case 'destructive':
      return 'text-destructive';
    case 'success':
      return 'text-success';
    default:
      return 'text-muted-foreground';
  }
}

/** A live task whose active run was asked to stop and is awaiting runner acknowledgment. */
export function isAgentTaskCanceling(
  task: Pick<AgentTaskView, 'stage'> & {
    latest_run: Pick<AgentTaskRun, 'cancel_requested_at'> | null;
  },
): boolean {
  return !isClosedAgentTaskStage(task.stage) && task.latest_run?.cancel_requested_at != null;
}

export function agentTaskRunStatusTone(status: AgentTaskRunStatus): TaskStageBadgeVariant {
  switch (status) {
    case 'queued':
    case 'dispatched':
      return 'warning';
    case 'running':
      return 'info';
    case 'completed':
      return 'success';
    case 'failed':
      return 'destructive';
    default:
      return 'secondary';
  }
}

export function isTerminalAgentTaskRunStatus(status: AgentTaskRunStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled';
}

const AGENT_TASK_FAILURE_LABELS: Readonly<Record<string, string>> = {
  lease_expired: 'The task lease expired before the runner finished',
  delivery_lost: 'The runner never received this run',
  source_folder_unavailable: 'Folder is unavailable on this computer',
  plugin_config_failed: 'Could not prepare the agent plugin',
  spawn_failed: 'Could not start the agent',
  agent_error: 'The agent reported an error',
  agent_exit_nonzero: 'The agent exited with an error',
  git_push_authentication: 'Git rejected the push credentials',
  runner_shutdown: 'The runner stopped before the task finished',
  runner_restarted: 'The runner restarted before the task finished',
  runner_lost: 'The runner stopped reporting before the task finished',
};

export function agentTaskFailureLabel(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return AGENT_TASK_FAILURE_LABELS[reason] ?? reason;
}

export function promptExcerpt(prompt: string, limit = 140): string {
  const singleLine = prompt.replace(/\s+/g, ' ').trim();
  return singleLine.length > limit ? `${singleLine.slice(0, limit)}…` : singleLine;
}

/** Model label advertised by the runner, falling back to the stored model id. */
export function agentTaskModelLabel(
  run: Pick<AgentTaskRun, 'model'> | null | undefined,
  runner: TaskRunnerView | null | undefined,
): string | null {
  if (!run?.model) return null;
  const option = runner?.capabilities.models.find((model) => model.id === run.model);
  return option?.label ?? run.model;
}

/** Elapsed run duration: `0s`, `12s`, `1m 2s`, `1h 0m 5s`. */
export function formatRunDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (hours > 0 || total >= 60) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(' ');
}

function scaledToken(value: number): string {
  const scaled = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return String(scaled);
}

/** Compact token count: `517`, `12.2K`, `517K`, `1.2M`. */
export function formatCompactTokens(value: number): string {
  if (value < 1_000) return String(Math.max(0, Math.round(value)));
  if (value < 1_000_000) return `${scaledToken(value / 1_000)}K`;
  return `${scaledToken(value / 1_000_000)}M`;
}

/** Exact token count with digit grouping: `12,345`. */
export function formatExactTokens(value: number): string {
  return new Intl.NumberFormat('en-US').format(Math.max(0, Math.round(value)));
}

/** Cache-hit share of prompt input; never rounds a partial hit to 100%. */
export function formatCacheHitPercent(
  cacheReadTokens: number,
  promptTokens: number,
): string | null {
  if (promptTokens <= 0) return null;
  if (cacheReadTokens <= 0) return '0';
  if (cacheReadTokens >= promptTokens) return '100';
  const percent = (cacheReadTokens / promptTokens) * 100;
  const rounded = Math.round(percent * 10) / 10;
  return rounded >= 100 ? '99.9' : String(rounded);
}

export function formatUsageLabel(usage: { totalTokens: number }): string {
  return `Usage ${formatCompactTokens(usage.totalTokens)} tok`;
}

function padTwo(value: number): string {
  return String(value).padStart(2, '0');
}

const TASK_TIMESTAMP_FORMAT = new Intl.DateTimeFormat('en', {
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Compact local timestamp with date: `Dec 26, 23:34`. */
export function formatTaskTimestamp(ms: number): string {
  return TASK_TIMESTAMP_FORMAT.format(new Date(ms));
}

/** Fixed-width list timestamp: `MM/DD HH:mm`, so every row aligns in one column. */
export function formatTaskListTime(ms: number): string {
  const date = new Date(ms);
  return `${padTwo(date.getMonth() + 1)}/${padTwo(date.getDate())} ${padTwo(date.getHours())}:${padTwo(date.getMinutes())}`;
}

/** Compact list age: `now`, `5m`, `3h`, `4d`, `2mo`, `1y`. */
export function formatTaskListAge(ms: number, now: number = Date.now()): string {
  const diff = Math.max(0, now - ms);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return 'now';
  if (diff < hour) return `${Math.floor(diff / minute)}m`;
  if (diff < day) return `${Math.floor(diff / hour)}h`;
  if (diff < 30 * day) return `${Math.floor(diff / day)}d`;
  if (diff < 365 * day) return `${Math.floor(diff / (30 * day))}mo`;
  return `${Math.floor(diff / (365 * day))}y`;
}

/** Compact local timestamp: `HH:mm` today, month/day for this year, full date otherwise. */
export function formatMessageClock(ms: number, now: number = Date.now()): string {
  const date = new Date(ms);
  const current = new Date(now);
  const clock = `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}`;
  if (
    date.getFullYear() === current.getFullYear() &&
    date.getMonth() === current.getMonth() &&
    date.getDate() === current.getDate()
  ) {
    return clock;
  }
  const day = `${date.getMonth() + 1}/${date.getDate()}`;
  if (date.getFullYear() === current.getFullYear()) return `${day} ${clock}`;
  return `${date.getFullYear()}-${padTwo(date.getMonth() + 1)}-${padTwo(date.getDate())} ${clock}`;
}
