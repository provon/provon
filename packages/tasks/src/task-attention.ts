import type { AgentTaskStage } from './tasks.js';

/**
 * A task's handoff to a person: why it stopped, what was confirmed saved, and
 * what someone can do next. The model is runtime-neutral; coding adapters
 * supply coding-specific progress values (for example a commit) while the UI
 * only renders the generic shape.
 */

export const TASK_ATTENTION_KINDS = ['answer', 'unblock', 'reconnect', 'decide', 'review'] as const;

export type TaskAttentionKind = (typeof TASK_ATTENTION_KINDS)[number];

export interface TaskAttentionProgress {
  /** The kind of progress, such as `commit` or `report`. */
  label: string;
  /** The confirmed progress value, formatted for display. */
  value: string;
}

export interface TaskAttention {
  id: string;
  kind: TaskAttentionKind;
  since: number;
  /** One action-oriented line describing what a person needs to do. */
  headline: string;
  /** Supporting context or guidance; null when the headline is enough. */
  guidance: string | null;
  /** Last confirmed progress reported by the runtime; empty when unknown. */
  progress: TaskAttentionProgress[];
  /** Whether continuing reuses the previous session/context; null when unknown. */
  continuesContext: boolean | null;
}

export interface TaskAttentionNotice {
  taskId: string;
  taskTitle: string;
  attention: TaskAttention;
}

interface AttentionTask {
  stage: AgentTaskStage;
  updated_at: number;
  open_question: { id: string; asked_at: number } | null;
  latest_run: {
    id: string;
    completed_at: number | null;
    failure_reason: string | null;
    result: Record<string, unknown> | null;
  } | null;
}

interface AttentionRunner {
  online: boolean;
  last_seen_at: number;
  device_name?: string | null;
}

function commitId(value: unknown): string | null {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)
    ? value.toLowerCase()
    : null;
}

function progressFor(result: Record<string, unknown> | null): TaskAttentionProgress[] {
  const head = commitId(result?.['head_commit']);
  const base = commitId(result?.['base_commit']);
  return head && base && head !== base ? [{ label: 'commit', value: head.slice(0, 12) }] : [];
}

function continuesContextFor(result: Record<string, unknown> | null): boolean | null {
  const session = result?.['session_id'];
  return typeof session === 'string' && session.trim().length > 0 ? true : null;
}

/** Summarize the current handoff state of a task, or null when no person is needed. */
export function taskAttentionFor(
  task: AttentionTask,
  runner?: AttentionRunner | null,
): TaskAttention | null {
  const run = task.latest_run;
  if (!run) return null;
  const progress = progressFor(run.result);
  const continuesContext = continuesContextFor(run.result);

  if (task.stage === 'working' && runner?.online === false) {
    const device = runner.device_name?.trim();
    return {
      id: `${run.id}:offline:${runner.last_seen_at}`,
      kind: 'reconnect',
      since: runner.last_seen_at,
      headline: 'Reconnect to continue',
      guidance: device
        ? `${device} went offline while this task was running. Bring it back online and check the last run before continuing.`
        : 'The runner went offline while this task was running. Bring it back online and check the last run before continuing.',
      progress,
      continuesContext,
    };
  }
  if (task.stage === 'review') {
    return {
      id: `${run.id}:review`,
      kind: 'review',
      since: run.completed_at ?? task.updated_at,
      headline: 'Review the result to finish',
      guidance: 'Accept the result or request changes below.',
      progress: [],
      continuesContext,
    };
  }
  if (task.stage !== 'needs_you') return null;

  const question = task.open_question;
  const shared = {
    since: question?.asked_at ?? run.completed_at ?? task.updated_at,
    progress,
    continuesContext,
  };
  if (question) {
    return {
      ...shared,
      id: question.id,
      kind: 'answer',
      headline: 'The agent needs your answer',
      guidance: 'Answer below to let the task continue.',
    };
  }
  switch (run.failure_reason) {
    case 'git_push_authentication': {
      const device = runner?.device_name?.trim();
      return {
        ...shared,
        id: run.id,
        kind: 'unblock',
        headline: 'Restore Git push access to continue',
        guidance: device
          ? `Git push was rejected on ${device}. Restore access there, then continue the task.`
          : 'Git push was rejected because the credentials were not accepted. Restore access, then continue the task.',
      };
    }
    case 'lease_expired':
    case 'runner_shutdown':
    case 'runner_restarted':
      return {
        ...shared,
        id: run.id,
        kind: 'reconnect',
        headline: 'Check the last run before continuing',
        guidance:
          'The runner stopped reporting before the task finished. Check that it is online and verify any unfinished external action before continuing.',
      };
    case 'source_folder_unavailable':
      return {
        ...shared,
        id: run.id,
        kind: 'unblock',
        headline: 'Make the source folder available to continue',
        guidance:
          "The runner could not open the task's source folder. Restore it on the runner, then continue the task.",
      };
    default:
      return {
        ...shared,
        id: run.id,
        kind: 'decide',
        headline: 'Decide how to continue',
        guidance:
          'The task stopped before finishing. Review the last run and check the outcome of any unfinished external action before continuing.',
      };
  }
}
