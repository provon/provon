/**
 * Registry-driven fan-out for work that becomes possible once a trace summary
 * is visible (`conversation_settled`). Memory extraction contributes a named
 * handler; both runtime entrypoints (Cloudflare pipeline and the Node
 * background loop) compose the same handler list from their own recorder
 * bindings and run it through this bus.
 *
 * The bus runs handlers sequentially and isolates failures: one family's
 * failure is reported through the sink and never blocks the others or trace
 * visibility. This module is framework-free and safe in Workers and Node.
 */

export interface SettledAnalysisTraceRecorder {
  recordTraces(projectId: string, traceIds: readonly string[]): Promise<unknown>;
}

export interface SettledAnalysisHandler {
  /** Stable log/registry token, e.g. `memory-extraction`. */
  readonly name: string;
  /** Suffix appended after `[name]` in the failure log line. */
  readonly failureMessage: string;
  /**
   * Whether the bus isolates a failure (default true): log through the sink
   * and continue with later handlers. Set false for a critical dispatch whose
   * failure must propagate so the job is retried.
   */
  readonly isolate?: boolean;
  run(projectId: string, traceIds: readonly string[]): Promise<void>;
}

export interface SettledAnalysisDependencies {
  memoryExtractionRecorder?: SettledAnalysisTraceRecorder;
}

/** Build the canonical ordered handler list from the recorder bindings a composition root provides. */
export function createSettledAnalysisHandlers(
  deps: SettledAnalysisDependencies,
): SettledAnalysisHandler[] {
  const handlers: SettledAnalysisHandler[] = [];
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
        if (handler.isolate === false) throw error;
        this.errorSink(`[${handler.name}] ${handler.failureMessage}`, error);
      }
    }
  }
}
