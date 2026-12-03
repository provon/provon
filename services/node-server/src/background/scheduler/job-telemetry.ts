import { SpanKind, SpanStatusCode, context, metrics, trace, type Span } from '@opentelemetry/api';

export type JobRuntimeEvent =
  | {
      worker: string;
      event: 'batch';
      claimed: number;
      capacity: number;
      saturation: number;
    }
  | {
      worker: string;
      event:
        | 'job_started'
        | 'job_succeeded'
        | 'job_failed'
        | 'lease_renewed'
        | 'lease_lost'
        | 'settlement_failed';
      attempts: number;
      maxAttempts: number;
      queueAgeMs?: number;
      durationMs?: number;
      retrying?: boolean;
      deadLettered?: boolean;
      settlement?: 'ack' | 'nack';
      error?: string;
    };

export interface JobRuntimeObserver {
  record(event: JobRuntimeEvent): void;
  startJob?(input: {
    worker: string;
    attempts: number;
    maxAttempts: number;
    queueAgeMs?: number;
  }): Span;
  runWithSpan?<T>(span: Span | undefined, fn: () => Promise<T>): Promise<T>;
}

export function createOpenTelemetryJobObserver(): JobRuntimeObserver {
  const meter = metrics.getMeter('@provon/node-server-workers');
  const tracer = trace.getTracer('@provon/node-server-workers');
  const events = meter.createCounter('provon.worker.events', {
    description: 'Count of worker lifecycle events',
  });
  const duration = meter.createHistogram('provon.worker.job.duration', { unit: 'ms' });
  const queueAge = meter.createHistogram('provon.worker.job.queue_age', { unit: 'ms' });
  const saturation = meter.createHistogram('provon.worker.batch.saturation', { unit: '1' });
  const claimed = meter.createHistogram('provon.worker.batch.claimed', { unit: '{job}' });

  return {
    record(event) {
      const attributes = {
        'messaging.system': 'provon',
        'messaging.destination.name': event.worker,
        'messaging.operation.type': event.event === 'batch' ? 'receive' : 'process',
        'provon.worker.name': event.worker,
        'provon.worker.event': event.event,
        ...('attempts' in event
          ? {
              'provon.worker.attempt': event.attempts,
              'provon.worker.max_attempts': event.maxAttempts,
              ...(event.retrying === undefined ? {} : { 'provon.worker.retrying': event.retrying }),
              ...(event.deadLettered === undefined
                ? {}
                : { 'provon.worker.dead_lettered': event.deadLettered }),
              ...(event.settlement === undefined
                ? {}
                : { 'provon.worker.settlement': event.settlement }),
            }
          : {}),
      };
      events.add(1, attributes);
      if (event.event === 'batch') {
        claimed.record(event.claimed, attributes);
        saturation.record(event.saturation, attributes);
        return;
      }
      if (
        event.durationMs !== undefined &&
        event.event !== 'job_started' &&
        event.event !== 'lease_renewed'
      ) {
        duration.record(event.durationMs, attributes);
      }
      if (event.queueAgeMs !== undefined) queueAge.record(event.queueAgeMs, attributes);
    },
    startJob(input) {
      return tracer.startSpan(`${input.worker} process`, {
        kind: SpanKind.CONSUMER,
        attributes: {
          'messaging.system': 'provon',
          'messaging.destination.name': input.worker,
          'messaging.operation.type': 'process',
          'provon.worker.name': input.worker,
          'provon.worker.attempt': input.attempts,
          'provon.worker.max_attempts': input.maxAttempts,
          ...(input.queueAgeMs === undefined
            ? {}
            : { 'provon.worker.queue_age_ms': input.queueAgeMs }),
        },
      });
    },
    runWithSpan(span, fn) {
      return span ? context.with(trace.setSpan(context.active(), span), fn) : fn();
    },
  };
}

export function endJobSpan(span: Span | undefined, error?: string): void {
  if (!span) return;
  if (error) {
    span.setStatus({ code: SpanStatusCode.ERROR, message: error });
    span.addEvent('exception', { 'exception.message': error });
  } else {
    span.setStatus({ code: SpanStatusCode.OK });
  }
  span.end();
}

export function jobCreatedAt(job: unknown): number | undefined {
  if (!job || typeof job !== 'object' || !('createdAt' in job)) return undefined;
  const value = job.createdAt;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
