/**
 * Task watches and follow-up events.
 *
 * A task can watch one pull request: when a new commit, a failing check, or a
 * review comment arrives, a pure rule decides whether the task should wake for
 * another run, stay silent, or pause for the team. Every ingested event leaves
 * a decision record so ignored events can be audited.
 */
import {
  buildAgentTaskRunPrompt,
  isAgentTaskClosed,
  type AgentTaskComment,
  type AgentTaskQuestion,
  type AgentTaskStage,
} from './tasks.js';

export type TaskWatchProvider = 'github';
export type TaskWatchKind = 'pull_request';
export type TaskWatchStatus = 'watching' | 'paused' | 'stopped' | 'merged' | 'closed';

export type TaskEventAction =
  | 'opened'
  | 'synchronize'
  | 'checks_failed'
  | 'checks_passed'
  | 'review_comment'
  | 'ready_for_review'
  | 'merged'
  | 'closed';

export type TaskEventActorKind = 'team' | 'agent' | 'service' | 'unknown';

export type TaskWatchPauseReason = 'fix_cycle_cap' | 'comment_cap' | 'human_takeover';

export type TaskWatchEventDecision = 'wake' | 'drop' | 'pause';

export type TaskWatchEventReason =
  | 'woke'
  | 'already_terminal'
  | 'already_paused'
  | 'stale_event'
  | 'review_bot'
  | 'draft_pr'
  | 'draft_unknown'
  | 'duplicate_head'
  | 'no_action_needed'
  | 'task_closed'
  | 'task_busy'
  | 'fix_cycle_cap'
  | 'comment_cap'
  | 'human_takeover';

export const TASK_WATCH_PROVIDERS: readonly TaskWatchProvider[] = ['github'];
export const TASK_WATCH_KINDS: readonly TaskWatchKind[] = ['pull_request'];
export const TASK_WATCH_STATUSES: readonly TaskWatchStatus[] = [
  'watching',
  'paused',
  'stopped',
  'merged',
  'closed',
];
export const TASK_EVENT_ACTIONS: readonly TaskEventAction[] = [
  'opened',
  'synchronize',
  'checks_failed',
  'checks_passed',
  'review_comment',
  'ready_for_review',
  'merged',
  'closed',
];
export const TASK_EVENT_ACTOR_KINDS: readonly TaskEventActorKind[] = [
  'team',
  'agent',
  'service',
  'unknown',
];

/** Automatic fix cycles (checks failing or new commits) before the watch pauses. */
export const TASK_WATCH_MAX_FIX_CYCLES = 3;
/** Consecutive comment-only wakes before the watch pauses. */
export const TASK_WATCH_MAX_COMMENT_WAKES = 10;

const WAKE_ACTIONS: readonly TaskEventAction[] = [
  'synchronize',
  'checks_failed',
  'review_comment',
  'ready_for_review',
  'merged',
  'closed',
];
const FIX_CYCLE_ACTIONS: readonly TaskEventAction[] = ['checks_failed', 'synchronize'];

export interface TaskWatch {
  id: string;
  project_id: string;
  task_id: string;
  provider: TaskWatchProvider;
  kind: TaskWatchKind;
  repo: string;
  number: number;
  status: TaskWatchStatus;
  draft: boolean | null;
  head_sha: string | null;
  last_event_at: number | null;
  fix_cycles: number;
  comment_wakes: number;
  paused_reason: TaskWatchPauseReason | null;
  created_at: number;
  updated_at: number;
}

export interface TaskWatchEventInput {
  provider: TaskWatchProvider;
  kind: TaskWatchKind;
  repo: string;
  number: number;
  action: TaskEventAction;
  head_sha: string | null;
  draft: boolean | null;
  actor: string | null;
  actor_kind: TaskEventActorKind;
  review_bot: boolean;
  /** Why the event fired: failing check name, review comment text, and so on. */
  detail: string | null;
  occurred_at: number;
}

export interface TaskWatchEventRecord {
  id: string;
  project_id: string;
  task_id: string;
  watch_id: string;
  provider: TaskWatchProvider;
  kind: TaskWatchKind;
  repo: string;
  number: number;
  action: TaskEventAction;
  head_sha: string | null;
  draft: boolean | null;
  actor: string | null;
  actor_kind: TaskEventActorKind;
  detail: string | null;
  occurred_at: number;
  received_at: number;
  decision: TaskWatchEventDecision;
  reason: TaskWatchEventReason;
  run_id: string | null;
}

export type TaskWatchEventRecordInput = Omit<TaskWatchEventRecord, 'id'>;

export interface TaskWatchDecision {
  decision: TaskWatchEventDecision;
  reason: TaskWatchEventReason;
  /** Watch state after applying the event (unchanged for most drops). */
  watch: TaskWatch;
  /** Team-facing note when the watch paused. */
  handoff_note: string | null;
}

/** `owner/name` GitHub repository, normalized; null when invalid. */
export function normalizeGitHubRepository(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const match = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/.exec(trimmed);
  if (!match) return null;
  const name = trimmed.slice(trimmed.indexOf('/') + 1);
  if (name === '.' || name === '..' || name.startsWith('..')) return null;
  return trimmed;
}

export function taskWatchPauseNote(
  watch: Pick<TaskWatch, 'repo' | 'number'>,
  reason: TaskWatchPauseReason,
): string {
  const pullRequest = `${watch.repo}#${watch.number}`;
  switch (reason) {
    case 'fix_cycle_cap':
      return `Paused automatic follow-ups on ${pullRequest} after ${TASK_WATCH_MAX_FIX_CYCLES} automatic fix cycles without team input. Resume when you want it to continue.`;
    case 'comment_cap':
      return `Paused automatic follow-ups on ${pullRequest} after ${TASK_WATCH_MAX_COMMENT_WAKES} comment-only wakes. Resume when you want it to continue.`;
    case 'human_takeover':
      return `Paused automatic follow-ups on ${pullRequest} because new commits were pushed outside this task. Resume when you want it to continue.`;
  }
}

function laterEventTime(previous: number | null, occurredAt: number): number {
  return previous === null ? occurredAt : Math.max(previous, occurredAt);
}

function drop(
  watch: TaskWatch,
  reason: TaskWatchEventReason,
  event: TaskWatchEventInput,
  now: number,
  options: { advanceEventTime: boolean },
): TaskWatchDecision {
  return {
    decision: 'drop',
    reason,
    watch: options.advanceEventTime
      ? {
          ...watch,
          last_event_at: laterEventTime(watch.last_event_at, event.occurred_at),
          updated_at: now,
        }
      : watch,
    handoff_note: null,
  };
}

function taskStageBlock(stage: AgentTaskStage): TaskWatchEventReason | null {
  if (isAgentTaskClosed(stage)) return 'task_closed';
  if (stage !== 'review') return 'task_busy';
  return null;
}

function pause(
  watch: TaskWatch,
  reason: TaskWatchPauseReason,
  event: TaskWatchEventInput,
  now: number,
): TaskWatchDecision {
  return {
    decision: 'pause',
    reason,
    watch: {
      ...watch,
      status: 'paused',
      paused_reason: reason,
      last_event_at: laterEventTime(watch.last_event_at, event.occurred_at),
      updated_at: now,
    },
    handoff_note: taskWatchPauseNote(watch, reason),
  };
}

/**
 * Pure admission policy for one watched pull-request event.
 *
 * Order: terminal watches, merged/closed events, paused watches, stale events,
 * draft state (fail closed when unknown), automated review bots, inert actions,
 * human pushes (takeover), duplicate heads, task stage, budgets, then wake.
 */
export function decideTaskWatchEvent(input: {
  watch: TaskWatch;
  event: TaskWatchEventInput;
  taskStage: AgentTaskStage;
  now: number;
}): TaskWatchDecision {
  const { watch, event, taskStage, now } = input;
  if (watch.status === 'merged' || watch.status === 'closed' || watch.status === 'stopped') {
    return drop(watch, 'already_terminal', event, now, { advanceEventTime: false });
  }
  if (event.action === 'merged' || event.action === 'closed') {
    const terminalStatus: TaskWatchStatus = event.action === 'merged' ? 'merged' : 'closed';
    const terminalWatch: TaskWatch = {
      ...watch,
      status: terminalStatus,
      last_event_at: laterEventTime(watch.last_event_at, event.occurred_at),
      draft: event.draft ?? watch.draft,
      head_sha: event.head_sha ?? watch.head_sha,
      updated_at: now,
    };
    if (watch.status === 'paused') {
      return {
        decision: 'drop',
        reason: 'already_paused',
        watch: terminalWatch,
        handoff_note: null,
      };
    }
    const blocked = taskStageBlock(taskStage);
    if (blocked) {
      return { decision: 'drop', reason: blocked, watch: terminalWatch, handoff_note: null };
    }
    return { decision: 'wake', reason: 'woke', watch: terminalWatch, handoff_note: null };
  }
  if (watch.status === 'paused') {
    return drop(watch, 'already_paused', event, now, { advanceEventTime: false });
  }
  if (watch.last_event_at !== null && event.occurred_at < watch.last_event_at) {
    return drop(watch, 'stale_event', event, now, { advanceEventTime: false });
  }
  if (event.draft === true) return drop(watch, 'draft_pr', event, now, { advanceEventTime: true });
  if (event.draft === null)
    return drop(watch, 'draft_unknown', event, now, { advanceEventTime: true });
  if (event.action === 'review_comment' && event.review_bot) {
    return drop(watch, 'review_bot', event, now, { advanceEventTime: true });
  }
  if (!WAKE_ACTIONS.includes(event.action)) {
    return drop(watch, 'no_action_needed', event, now, { advanceEventTime: true });
  }
  if (event.action === 'synchronize' && event.actor_kind === 'team') {
    return pause(watch, 'human_takeover', event, now);
  }
  const nextHead = event.head_sha?.toLowerCase() ?? null;
  const previousHead = watch.head_sha?.toLowerCase() ?? null;
  if (event.action === 'synchronize' && nextHead !== null && nextHead === previousHead) {
    return drop(watch, 'duplicate_head', event, now, { advanceEventTime: true });
  }
  const blocked = taskStageBlock(taskStage);
  if (blocked) return drop(watch, blocked, event, now, { advanceEventTime: true });
  if (event.action === 'review_comment' && watch.comment_wakes >= TASK_WATCH_MAX_COMMENT_WAKES) {
    return pause(watch, 'comment_cap', event, now);
  }
  if (FIX_CYCLE_ACTIONS.includes(event.action) && watch.fix_cycles >= TASK_WATCH_MAX_FIX_CYCLES) {
    return pause(watch, 'fix_cycle_cap', event, now);
  }
  const headChanged = nextHead !== null && nextHead !== previousHead;
  const next: TaskWatch = {
    ...watch,
    draft: event.draft,
    head_sha: event.head_sha ?? watch.head_sha,
    last_event_at: laterEventTime(watch.last_event_at, event.occurred_at),
    fix_cycles: FIX_CYCLE_ACTIONS.includes(event.action) ? watch.fix_cycles + 1 : watch.fix_cycles,
    comment_wakes:
      event.action === 'review_comment'
        ? (headChanged ? 0 : watch.comment_wakes) + 1
        : headChanged
          ? 0
          : watch.comment_wakes,
    updated_at: now,
  };
  return { decision: 'wake', reason: 'woke', watch: next, handoff_note: null };
}

/** Prompt for a run woken by a watched pull-request event. */
export function buildTaskWatchEventPrompt(input: {
  prompt: string;
  comments: readonly AgentTaskComment[];
  questions: readonly AgentTaskQuestion[];
  watch: Pick<TaskWatch, 'repo' | 'number'>;
  event: Pick<TaskWatchEventInput, 'action' | 'head_sha' | 'actor' | 'detail'>;
}): string {
  const base = buildAgentTaskRunPrompt({
    prompt: input.prompt,
    comments: input.comments,
    questions: input.questions,
  });
  const lines = [
    `Watched pull request ${input.watch.repo}#${input.watch.number} update:`,
    `- Event: ${input.event.action}${input.event.actor ? ` by ${input.event.actor}` : ''}`,
    `- Head commit: ${input.event.head_sha ?? 'unknown'}`,
    ...(input.event.detail?.trim() ? [`- Detail: ${input.event.detail.trim()}`] : []),
    '',
    'Check whether the task result still holds and continue the work.',
  ];
  return `${base}\n\n${lines.join('\n')}`;
}
