import type { DiagnosticDispatchOutcome, DiagnosticTask } from './tasks.js';

/** One scope owns one running/pending task and at most one newer replacement. */
export interface DiagnosticTaskState {
  job: DiagnosticTask;
  nextJob: DiagnosticTask | null;
  status: 'pending' | 'in_progress' | 'dead_letter';
  attempts: number;
  maxAttempts: number;
  nextRunAt: number;
  lockedUntil: number | null;
  receipt: string | null;
  lastError: string | null;
  completedAt: number | null;
}

export interface DiagnosticTaskReceipt {
  scopeKey: string;
  revision: string;
  receipt: string;
}

export interface ClaimedDiagnosticTask {
  job: DiagnosticTask;
  attempts: number;
  maxAttempts: number;
  receipt: DiagnosticTaskReceipt;
}

export type DiagnosticTaskClaim =
  | ({ state: 'claimed' } & ClaimedDiagnosticTask)
  | { state: 'busy' }
  | { state: 'stale' }
  | { state: 'deferred'; availableAt: number };

export function createTaskState(job: DiagnosticTask, maxAttempts: number): DiagnosticTaskState {
  return {
    job,
    nextJob: null,
    status: 'pending',
    attempts: 0,
    maxAttempts,
    nextRunAt: job.availableAt,
    lockedUntil: null,
    receipt: null,
    lastError: null,
    completedAt: null,
  };
}

export function enqueueTask(
  current: DiagnosticTaskState | null,
  job: DiagnosticTask,
  maxAttempts: number,
): { state: DiagnosticTaskState; outcome: DiagnosticDispatchOutcome } {
  if (
    current?.status === 'pending' &&
    current.job.revision === job.revision &&
    job.availableAt < current.nextRunAt
  ) {
    return { state: { ...current, job, nextRunAt: job.availableAt }, outcome: { scheduled: true } };
  }
  if (
    current?.status !== 'dead_letter' &&
    (current?.job.revision === job.revision || current?.nextJob?.revision === job.revision)
  ) {
    return { state: current, outcome: { scheduled: false } };
  }
  const running = current?.status === 'in_progress';
  const replaced = running ? current.nextJob : current?.status === 'pending' ? current.job : null;
  return {
    state: running ? { ...current, nextJob: job } : createTaskState(job, maxAttempts),
    outcome: { scheduled: true, ...(replaced ? { supersededJobs: [replaced] } : {}) },
  };
}

/** Expired work yields to the latest replacement; a lost attempt still counts. */
export function recoverExpiredTask(state: DiagnosticTaskState, now: number): DiagnosticTaskState {
  if (state.status !== 'in_progress' || state.lockedUntil === null || state.lockedUntil > now)
    return state;
  if (state.nextJob) return createTaskState(state.nextJob, state.maxAttempts);
  return {
    ...state,
    status: state.attempts >= state.maxAttempts ? 'dead_letter' : 'pending',
    lockedUntil: null,
    receipt: null,
    lastError: 'Task execution lease expired.',
    completedAt: state.attempts >= state.maxAttempts ? now : null,
  };
}

export function claimTask(
  current: DiagnosticTaskState | null,
  input: { now: number; lockMs: number; receipt: string; revision?: string },
): { state: DiagnosticTaskState | null; claim: DiagnosticTaskClaim } {
  const state = current ? recoverExpiredTask(current, input.now) : null;
  if (
    !state ||
    state.status === 'dead_letter' ||
    (input.revision !== undefined && state.job.revision !== input.revision)
  ) {
    return { state, claim: { state: 'stale' } };
  }
  if (state.status === 'in_progress') return { state, claim: { state: 'busy' } };
  if (state.nextRunAt > input.now) {
    return { state, claim: { state: 'deferred', availableAt: state.nextRunAt } };
  }
  const claimed: DiagnosticTaskState = {
    ...state,
    status: 'in_progress',
    attempts: state.attempts + 1,
    lockedUntil: input.now + input.lockMs,
    receipt: input.receipt,
    completedAt: null,
  };
  return {
    state: claimed,
    claim: {
      state: 'claimed',
      job: claimed.job,
      attempts: claimed.attempts,
      maxAttempts: claimed.maxAttempts,
      receipt: {
        scopeKey: claimed.job.scopeKey,
        revision: claimed.job.revision,
        receipt: input.receipt,
      },
    },
  };
}

export function matchesTaskReceipt(
  state: DiagnosticTaskState | null,
  receipt: DiagnosticTaskReceipt,
): state is DiagnosticTaskState {
  return Boolean(
    state &&
    state.status === 'in_progress' &&
    state.job.scopeKey === receipt.scopeKey &&
    state.job.revision === receipt.revision &&
    state.receipt === receipt.receipt,
  );
}

export function renewTaskLease(
  state: DiagnosticTaskState | null,
  receipt: DiagnosticTaskReceipt,
  input: { now: number; lockMs: number },
): DiagnosticTaskState | null {
  if (
    !matchesTaskReceipt(state, receipt) ||
    state.lockedUntil === null ||
    state.lockedUntil <= input.now
  )
    return null;
  return { ...state, lockedUntil: input.now + input.lockMs };
}

export function settleTask(
  state: DiagnosticTaskState | null,
  receipt: DiagnosticTaskReceipt,
  result: { now: number; error?: string; retryable?: boolean; retryDelayMs?: number },
): DiagnosticTaskState | null {
  if (
    !matchesTaskReceipt(state, receipt) ||
    state.lockedUntil === null ||
    state.lockedUntil <= result.now
  )
    return state;
  if (state.nextJob) return createTaskState(state.nextJob, state.maxAttempts);
  if (result.error === undefined) return null;
  const terminal = result.retryable === false || state.attempts >= state.maxAttempts;
  return {
    ...state,
    status: terminal ? 'dead_letter' : 'pending',
    nextRunAt: terminal ? state.nextRunAt : result.now + (result.retryDelayMs ?? 0),
    lockedUntil: null,
    receipt: null,
    lastError: result.error,
    completedAt: terminal ? result.now : null,
  };
}
