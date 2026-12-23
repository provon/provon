import type { UpdateState } from './update-state.js';

/** Validated polling delays; maxBackoffMs caps the final randomized delay. */
export interface UpdateScheduleConfig {
  readonly intervalMs: number;
  readonly maxBackoffMs: number;
  readonly jitter: number;
}

const MIN_DURATION_MS = 1000;
const MAX_DURATION_MS = 2_147_483_647;
export const DEFAULT_UPDATE_CHECK_INTERVAL_MS = 600_000;
export const DEFAULT_UPDATE_CHECK_MAX_BACKOFF_MS = 3_600_000;
export const DEFAULT_UPDATE_CHECK_JITTER = 0.2;

function durationMs(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `${name} must be an integer from ${MIN_DURATION_MS} through ${MAX_DURATION_MS}.`,
    );
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < MIN_DURATION_MS || value > MAX_DURATION_MS) {
    throw new Error(
      `${name} must be an integer from ${MIN_DURATION_MS} through ${MAX_DURATION_MS}.`,
    );
  }
  return value;
}

/** Resolves ordinary update polling settings from the desktop environment. */
export function resolveUpdateScheduleConfig(env: NodeJS.ProcessEnv): UpdateScheduleConfig {
  const intervalMs = durationMs(
    env,
    'PROVON_DESKTOP_UPDATE_CHECK_INTERVAL_MS',
    DEFAULT_UPDATE_CHECK_INTERVAL_MS,
  );
  const maxBackoffMs = durationMs(
    env,
    'PROVON_DESKTOP_UPDATE_CHECK_MAX_BACKOFF_MS',
    Math.max(intervalMs, DEFAULT_UPDATE_CHECK_MAX_BACKOFF_MS),
  );
  const rawJitter = env['PROVON_DESKTOP_UPDATE_CHECK_JITTER'];
  const jitter =
    rawJitter === undefined
      ? DEFAULT_UPDATE_CHECK_JITTER
      : rawJitter.trim()
        ? Number(rawJitter)
        : NaN;
  if (!Number.isFinite(jitter) || jitter < 0 || jitter > 1 || maxBackoffMs < intervalMs) {
    throw new Error(
      'Update check jitter must be in [0, 1] and max backoff must cover the check interval.',
    );
  }
  return { intervalMs, maxBackoffMs, jitter };
}

/** Completion-based deadline shared by periodic, foreground, resume, and manual checks. */
export class UpdateSchedule {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending: Promise<UpdateState> | undefined;
  private activeChecks = 0;
  private disposed = false;
  private nextCheck = -Infinity;
  private delay: number;

  constructor(
    private readonly updates: {
      check(manual?: boolean): Promise<UpdateState>;
      readonly state: UpdateState;
    },
    private readonly config: UpdateScheduleConfig,
    private readonly random: () => number = Math.random,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.delay = config.intervalMs;
  }

  /**
   * Start immediately when due; manual requests bypass the deadline and share
   * in-flight work. Disposal rejects new work.
   */
  async check(manual = false, force = manual): Promise<UpdateState> {
    if (this.disposed) throw new Error('Update polling is disposed.');
    if (this.pending !== undefined && !manual) return this.pending;
    if (!force && this.now() < this.nextCheck) return this.updates.state;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.activeChecks++;
    this.pending = Promise.resolve()
      .then(() => {
        if (this.disposed) throw new Error('Update polling is disposed.');
        return this.updates.check(manual);
      })
      .then(
        (state) => {
          this.complete(state.phase === 'error' && state.failedOperation === 'check');
          return state;
        },
        (error: unknown) => {
          this.complete(true);
          throw error;
        },
      );
    return this.pending;
  }

  /** Stop timers and prevent late completion from rearming. */
  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private complete(failed: boolean): void {
    // Joined callers advance the retry delay once after every caller settles.
    if (--this.activeChecks !== 0) return;
    this.pending = undefined;
    this.schedule(failed);
  }

  private schedule(failed: boolean): void {
    if (this.disposed) return;
    const { intervalMs, maxBackoffMs, jitter } = this.config;
    this.delay = failed ? Math.min(maxBackoffMs, this.delay * 2) : intervalMs;
    const lower = Math.max(1000, this.delay * (1 - jitter));
    const upper = Math.min(maxBackoffMs, this.delay * (1 + jitter));
    const delay = Math.round(lower + (upper - lower) * this.random());
    this.nextCheck = this.now() + delay;
    this.timer = setTimeout(() => {
      void this.check(false, true).catch((error: unknown) => {
        console.error(error);
      });
    }, delay);
  }
}
