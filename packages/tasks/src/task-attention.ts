import {
  parseTaskChanges,
  type AgentTaskRun,
  type TaskAttention,
  type TaskAttentionProgress,
  type TaskAttentionSubject,
  type TaskRunnerPresence,
} from './tasks.js';

function commitId(value: unknown): string | null {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)
    ? value.toLowerCase()
    : null;
}

/**
 * Progress a run confirmed it saved: a new commit, and the working-tree changes
 * the runner reported. Uncommitted work counts because it is preserved on the
 * runner machine even when the run stopped before committing.
 */
export function taskRunProgress(
  result: Record<string, unknown> | null | undefined,
): TaskAttentionProgress[] {
  if (!result) return [];
  const progress: TaskAttentionProgress[] = [];
  const head = commitId(result['head_commit']);
  const base = commitId(result['base_commit']);
  if (head && base && head !== base) {
    progress.push({ label: 'commit', value: head.slice(0, 12) });
  }
  const changes = parseTaskChanges(result['changes']);
  if (changes && changes.total > 0) {
    const files = `${changes.total} ${changes.total === 1 ? 'file' : 'files'}`;
    const totals =
      changes.added > 0 || changes.deleted > 0 ? ` (+${changes.added} -${changes.deleted})` : '';
    progress.push({ label: 'changes', value: `${files}${totals}` });
  }
  return progress;
}

function continuesContextFor(
  run: AgentTaskRun,
  runner: TaskRunnerPresence | null | undefined,
): boolean | null {
  const session = run.agent_session_id ?? sessionIdFromResult(run.result);
  if (!session) return null;
  if (runner?.session_resume === false) return null;
  return true;
}

function sessionIdFromResult(result: Record<string, unknown> | null): string | null {
  const value = result?.['agent_session_id'];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * The attention a task currently needs, or null when no one has to act. This is
 * the only derivation of task handoffs; Inbox entries and the Workbench task
 * list/detail all read the same result.
 */
export function deriveTaskAttention(input: {
  task: TaskAttentionSubject;
  runner: TaskRunnerPresence | null;
}): TaskAttention | null {
  const { task, runner } = input;
  const run = task.latest_run;
  if (!run) return null;
  const typedRun = run as AgentTaskRun;
  const progress = taskRunProgress(run.result);
  const continuesContext = continuesContextFor(typedRun, runner);
  const device = runner?.device_name?.trim();

  if (task.stage === 'queued') {
    if (!runner || runner.online) return null;
    return {
      id: `${run.id}:runner-offline:${runner.last_seen_at}`,
      kind: 'reconnect',
      since: runner.last_seen_at,
      headline: `Waiting for ${device || 'the runner'} to come online`,
      guidance: device
        ? `Start the runner on ${device} to run this task.`
        : 'Start the task runner on its computer to run this task.',
      progress: [],
      continuesContext: null,
    };
  }

  if (task.stage === 'working' && runner?.online === false) {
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

  if (task.stage !== 'needs_input') return null;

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
    case 'git_push_authentication':
      return {
        ...shared,
        id: run.id,
        kind: 'unblock',
        headline: 'Restore Git push access to continue',
        guidance: device
          ? `Git push was rejected on ${device}. Restore access there, then continue the task.`
          : 'Git push was rejected because the credentials were not accepted. Restore access, then continue the task.',
      };
    case 'source_folder_unavailable':
      return {
        ...shared,
        id: run.id,
        kind: 'unblock',
        headline: 'Make the folder available to continue',
        guidance:
          "The runner could not open the task's folder. Restore it on the runner, then continue the task.",
      };
    case 'lease_expired':
    case 'delivery_lost':
    case 'runner_shutdown':
    case 'runner_restarted':
    case 'runner_lost':
      return {
        ...shared,
        id: run.id,
        kind: 'reconnect',
        headline: 'Check the last run before continuing',
        guidance:
          'The runner stopped reporting before the task finished. Check that it is online and verify any unfinished external action before continuing.',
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
