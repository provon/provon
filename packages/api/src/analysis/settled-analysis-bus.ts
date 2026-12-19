/**
 * Registry-driven fan-out for work that becomes possible once a trace summary
 * is visible (`conversation_settled`). The three analysis families —
 * diagnostics, guardrail finding promotion, and memory extraction — each
 * contribute a named handler. Both runtime entrypoints (Cloudflare pipeline
 * and the Node background loop) compose the same handler list from their own
 * recorder bindings and run it through this bus, so adding a family no longer
 * means editing two hardcoded call sequences.
 *
 * The bus runs handlers sequentially and isolates failures: one family's
 * failure is reported through the sink and never blocks the others or trace
 * visibility. This module is framework-free and safe in Workers and Node.
 */

export interface SettledAnalysisTraceRecorder {
  recordTraces(projectId: string, traceIds: readonly string[]): Promise<unknown>;
}

export interface DiagnosticRunEnqueuer {
  enqueueAutomaticRunsForTraces(
    projectId: string,
    input: { traceIds: readonly string[] },
  ): Promise<unknown>;
}

export interface SettledAnalysisHandler {
  /** Stable log/registry token, e.g. `memory-extraction`. */
  readonly name: string;
  /** Suffix appended after `[name]` in the failure log line. */
  readonly failureMessage: string;
  /**
   * Whether the bus isolates a failure (default true): log through the sink
   * and continue with later handlers. Set false for a critical dispatch whose
   * failure must propagate to the queue so the job is nacked and retried
   * (the Node diagnostic enqueue path).
   */
  readonly isolate?: boolean;
  run(projectId: string, traceIds: readonly string[]): Promise<void>;
}

export interface SettledAnalysisDependencies {
  diagnosticRuleEnqueuer?: DiagnosticRunEnqueuer;
  guardrailFindingRecorder?: SettledAnalysisTraceRecorder;
  memoryExtractionRecorder?: SettledAnalysisTraceRecorder;
}

export interface SettledAnalysisOptions {
  /**
   * Failure policy for the diagnostic enqueue. Cloudflare isolates it (the
   * summary job is acked and the failure is logged); the Node loop propagates
   * it so the durable job is nacked and retried. Defaults to isolate.
   */
  diagnosticFailure?: 'isolate' | 'propagate';
}

/**
 * Build the canonical ordered handler list from the recorder bindings a
 * composition root provides. Order matches the historical fan-out: diagnose
 * first, then promote guardrail findings, then extract memories.
 */
export function createSettledAnalysisHandlers(
  deps: SettledAnalysisDependencies,
  options: SettledAnalysisOptions = {},
): SettledAnalysisHandler[] {
  const handlers: SettledAnalysisHandler[] = [];
  const isolateDiagnostic = options.diagnosticFailure !== 'propagate';

  if (deps.diagnosticRuleEnqueuer) {
    const enqueuer = deps.diagnosticRuleEnqueuer;
    handlers.push({
      name: 'diagnostic-rules',
      failureMessage: 'run enqueue failed',
      isolate: isolateDiagnostic,
      run: (projectId, traceIds) =>
        enqueuer.enqueueAutomaticRunsForTraces(projectId, { traceIds }).then(() => undefined),
    });
  }

  if (deps.guardrailFindingRecorder) {
    const recorder = deps.guardrailFindingRecorder;
    handlers.push({
      name: 'guardrail-findings',
      failureMessage: 'recording failed',
      run: (projectId, traceIds) =>
        recorder.recordTraces(projectId, traceIds).then(() => undefined),
    });
  }

  if (deps.memoryExtractionRecorder) {
    const recorder = deps.memoryExtractionRecorder;
    handlers.push({
      name: 'memory-extraction',
      failureMessage: 'recording failed',
      run: (projectId, traceIds) =>
        recorder.recordTraces(projectId, traceIds).then(() => undefined),
    });
  }

  return handlers;
}

export type SettledAnalysisErrorSink = (message: string, error: unknown) => void;

/** Default sink preserves the historical two-argument `console.error` shape. */
export function consoleErrorSink(message: string, error: unknown): void {
  console.error(message, error);
}

export class SettledAnalysisBus {
  private readonly handlers: readonly SettledAnalysisHandler[];
  private readonly errorSink: SettledAnalysisErrorSink;

  constructor(
    handlers: readonly SettledAnalysisHandler[],
    errorSink: SettledAnalysisErrorSink = consoleErrorSink,
  ) {
    this.handlers = handlers;
    this.errorSink = errorSink;
  }

  get size(): number {
    return this.handlers.length;
  }

  get isEmpty(): boolean {
    return this.handlers.length === 0;
  }

  /** Run every handler in registration order, isolating failures by policy. */
  async run(projectId: string, traceIds: readonly string[]): Promise<void> {
    for (const handler of this.handlers) {
      try {
        await handler.run(projectId, traceIds);
      } catch (error) {
        // Critical dispatch (e.g. Node diagnostic enqueue) propagates to the
        // queue so the durable job is nacked and retried; later handlers skip.
        if (handler.isolate === false) throw error;
        this.errorSink(`[${handler.name}] ${handler.failureMessage}`, error);
      }
    }
  }
}
