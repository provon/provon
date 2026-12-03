/**
 * Per-run execution metrics for the comparison canvas.
 *
 * The canvas compares models, and on a model the two things that differ
 * visibly besides the text are *how fast the first token arrived* and *how
 * long the whole answer took*. These metrics are measured around the structured
 * Agent execution event stream. The first `assistant.output` event supplies the
 * visible output boundary, while the server-side execution record remains the
 * durable source for model/tool counts and terminal status.
 */
export interface RunMetrics {
  /** Time from request dispatch to the first streamed token, in ms. */
  ttftMs: number | null;
  /** Total wall-clock duration of the run, in ms. */
  durationMs: number | null;
  /** Characters of streamed output; a provider-independent size signal. */
  outputChars: number;
}

/**
 * Accumulates timings across one streaming execution.
 *
 * `now` is injected so the collector is testable without faking global time.
 */
export class RunMetricsCollector {
  readonly #now: () => number;
  readonly #startedAt: number;
  #firstTokenAt: number | null = null;
  #finishedAt: number | null = null;
  #outputChars = 0;

  constructor(now: () => number = () => Date.now()) {
    this.#now = now;
    this.#startedAt = now();
  }

  /** Records a streamed chunk, capturing first-token latency once. */
  recordToken(delta: string): void {
    if (this.#firstTokenAt === null) this.#firstTokenAt = this.#now();
    this.#outputChars += delta.length;
  }

  /** Marks the run complete; further calls keep the first completion time. */
  finish(): void {
    this.#finishedAt ??= this.#now();
  }

  /**
   * Snapshot of the metrics. Reading before `finish()` reports the duration so
   * far, so a still-streaming column can show live timing.
   */
  snapshot(): RunMetrics {
    const end = this.#finishedAt ?? this.#now();
    return {
      ttftMs: this.#firstTokenAt === null ? null : this.#firstTokenAt - this.#startedAt,
      durationMs: end - this.#startedAt,
      outputChars: this.#outputChars,
    };
  }
}

/** Formats a millisecond duration for a dense metric chip. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

/**
 * Output rate in characters per second. Returns `null` when the sample is too
 * short to be meaningful rather than reporting a wild extrapolation.
 */
export function outputRate(metrics: RunMetrics): number | null {
  const { durationMs, outputChars } = metrics;
  if (durationMs === null || durationMs < 250 || outputChars === 0) return null;
  return (outputChars / durationMs) * 1000;
}

/**
 * Compares a run's duration against the fastest run on the canvas, for the
 * relative "+1.2s" annotation. Returns `null` for the fastest run itself.
 */
export function durationDelta(metrics: RunMetrics, fastestMs: number | null): number | null {
  if (metrics.durationMs === null || fastestMs === null) return null;
  const delta = metrics.durationMs - fastestMs;
  return delta <= 0 ? null : delta;
}
