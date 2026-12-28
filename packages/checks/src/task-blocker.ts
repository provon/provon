interface BlockedRun {
  id: string;
  completed_at: number | null;
  failure_reason: string | null;
  result: Record<string, unknown> | null;
}

export interface TaskBlocker {
  id: string;
  since: number;
  reason:
    | 'question'
    | 'git_authentication'
    | 'runner_offline'
    | 'runner_interrupted'
    | 'source_folder'
    | 'run_failed';
  title: string;
  nextStep: string;
  localCommit: string | null;
  sessionRecorded: boolean;
}

export interface TaskBlockerNotice {
  taskId: string;
  taskTitle: string;
  blocker: TaskBlocker;
}

function commitId(value: unknown): string | null {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)
    ? value.toLowerCase()
    : null;
}

/** Check the current blocker from runner and task state, never from the agent's prose. */
export function checkTaskBlocker(
  task: {
    stage: string;
    updated_at: number;
    open_question: { id: string; asked_at: number } | null;
    latest_run: BlockedRun | null;
  },
  runner?: { online: boolean; last_seen_at: number } | null,
): TaskBlocker | null {
  const run = task.latest_run;
  if (!run) return null;
  if (task.stage === 'working' && runner?.online === false) {
    return {
      id: `${run.id}:offline:${runner.last_seen_at}`,
      since: runner.last_seen_at,
      reason: 'runner_offline',
      title: 'The runner went offline',
      nextStep: 'Bring the runner back online and check the last run before retrying.',
      localCommit: null,
      sessionRecorded: false,
    };
  }
  if (task.stage !== 'needs_you') return null;

  const question = task.open_question;
  const head = commitId(run.result?.['head_commit']);
  const base = commitId(run.result?.['base_commit']);
  const session = run.result?.['session_id'];
  const progress = {
    id: question?.id ?? run.id,
    since: question?.asked_at ?? run.completed_at ?? task.updated_at,
    localCommit: head && base && head !== base ? head : null,
    sessionRecorded: typeof session === 'string' && session.trim().length > 0,
  };
  if (question) {
    return {
      ...progress,
      reason: 'question',
      title: 'The agent needs your answer',
      nextStep: 'Answer below to let the task continue.',
    };
  }
  switch (run.failure_reason) {
    case 'git_push_authentication':
      return {
        ...progress,
        reason: 'git_authentication',
        title: 'Git rejected the push credentials',
        nextStep: 'Restore Git push access on the runner, then continue the task.',
      };
    case 'lease_expired':
    case 'runner_shutdown':
    case 'runner_restarted':
      return {
        ...progress,
        reason: 'runner_interrupted',
        title: 'The runner stopped reporting before the task finished',
        nextStep:
          'Check that the runner is online. Verify the outcome of any unfinished external action before continuing.',
      };
    case 'source_folder_unavailable':
      return {
        ...progress,
        reason: 'source_folder',
        title: 'The runner could not open the source folder',
        nextStep: 'Make the source folder available on the runner, then continue the task.',
      };
    default:
      return {
        ...progress,
        reason: 'run_failed',
        title: 'The task stopped before finishing',
        nextStep:
          'Review the last run and check the outcome of any unfinished external action before continuing.',
      };
  }
}
