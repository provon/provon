import type { AttributeValue, OTelSpan } from '@provon/telemetry-schema';
import type { Session, SessionEvent } from './dsh-types.js';
import { SessionTrace } from './session-trace.js';

export interface TraceManagerOptions {
  content: 'full' | 'summary';
  resourceAttributes(): Record<string, AttributeValue>;
  sink(spans: readonly OTelSpan[]): void;
  onTrace(sessionId: string, traceId: string): void;
}

/** Owns one event projection per live session and drops it on disposal. */
export class TraceManager {
  private readonly sessions = new Map<string, SessionTrace>();

  constructor(private readonly options: TraceManagerOptions) {}

  handle(session: Session, event: SessionEvent): void {
    this.traceFor(session.id).handle(event);
  }

  dispose(session: Session): void {
    const trace = this.sessions.get(session.id);
    if (!trace) return;
    trace.dispose(Date.now());
    this.sessions.delete(session.id);
  }

  disposeAll(): void {
    for (const trace of this.sessions.values()) trace.dispose(Date.now());
    this.sessions.clear();
  }

  private traceFor(sessionId: string): SessionTrace {
    const existing = this.sessions.get(sessionId);
    if (existing) return existing;
    const created = new SessionTrace({
      sessionId,
      content: this.options.content,
      resourceAttributes: this.options.resourceAttributes,
      sink: this.options.sink,
      onTrace: (traceId) => this.options.onTrace(sessionId, traceId),
    });
    this.sessions.set(sessionId, created);
    return created;
  }
}
