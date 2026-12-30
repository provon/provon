import { afterEach, describe, expect, it } from 'vitest';
import { createDuckDBExecutor, type DuckDBExecutor } from './query-executor.js';
import { ensureDuckDBTelemetrySchema } from './schema.js';
import { DuckDBTraceStore } from '@provon/telemetry-store/traces/trace-store';
import { createDuckDBTelemetrySummaryQueryService } from '@provon/telemetry-store/queries/telemetry-summary-query-service';
import { prepareTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import { getTaskRunDetailSubject } from '@provon/observability/conversation/detail-subject';
import {
  TASK_ID_ATTRIBUTE,
  TASK_RUN_ID_ATTRIBUTE,
} from '@provon/observability/trace/task-telemetry';

let executor: DuckDBExecutor;

afterEach(async () => {
  await executor?.close();
});

describe('task run telemetry subject against real DuckDB', () => {
  it('resolves one run Trajectory and Tree from shared-session telemetry by exact task_run_id', async () => {
    // The session root is shared across resumed runs and carries no task_run_id;
    // each run's forest hydrates it from the trace summary.
    executor = createDuckDBExecutor({ localPath: ':memory:' });
    await ensureDuckDBTelemetrySchema(executor);

    const traceStore = new DuckDBTraceStore({ executor });
    const summaryQueryService = createDuckDBTelemetrySummaryQueryService({ executor });
    const projectId = 'project-run-trace';

    const buildSpan = (input: {
      spanId: string;
      parentSpanId: string | null;
      startMs: number;
      operation: string;
      taskRunId?: string;
      text: string;
    }) => {
      const prepared = prepareTelemetrySpanForWrite({
        trace_id: 'trace-shared-session',
        span_id: input.spanId,
        parent_span_id: input.parentSpanId,
        name: input.spanId,
        start_ms: input.startMs,
        end_ms: input.startMs + 50,
        kind: 'INTERNAL',
        status: 'OK',
        conversation_id: 'claude-code:sess-shared',
        attributes: {
          'gen_ai.operation.name': input.operation,
          ...(input.taskRunId
            ? {
                [TASK_ID_ATTRIBUTE]: 'task-1',
                [TASK_RUN_ID_ATTRIBUTE]: input.taskRunId,
              }
            : {}),
          ...(input.operation === 'chat'
            ? {
                'gen_ai.input.messages': [{ role: 'user', content: input.text }],
                'gen_ai.output.messages': [{ role: 'assistant', content: `reply: ${input.text}` }],
              }
            : {}),
        },
      });
      return { sourceSpan: prepared.sourceSpan, enrichedSpan: prepared.enrichedSpan };
    };

    await traceStore.appendSpans(projectId, [
      buildSpan({
        spanId: 'session-root',
        parentSpanId: null,
        startMs: 1_000,
        operation: 'invoke_agent',
        text: '',
      }),
      buildSpan({
        spanId: 'call-run-1',
        parentSpanId: 'session-root',
        startMs: 1_100,
        operation: 'chat',
        taskRunId: 'run-1',
        text: 'first run question',
      }),
      buildSpan({
        spanId: 'call-untagged',
        parentSpanId: 'session-root',
        startMs: 1_500,
        operation: 'chat',
        text: 'untagged background call',
      }),
      buildSpan({
        spanId: 'call-run-2',
        parentSpanId: 'session-root',
        startMs: 5_100,
        operation: 'chat',
        taskRunId: 'run-2',
        text: 'second run question',
      }),
    ]);
    await traceStore.materializeSummariesForTraceIds(projectId, ['trace-shared-session']);

    const deps = { summaryQueryService, tracePayloadReader: traceStore };
    const run1 = await getTaskRunDetailSubject(deps, projectId, 'run-1');
    const run2 = await getTaskRunDetailSubject(deps, projectId, 'run-2');
    const missing = await getTaskRunDetailSubject(deps, projectId, 'run-never-reported');

    expect(missing).toBeNull();
    expect(run1).not.toBeNull();
    expect(run1!.conversationId).toBe('claude-code:sess-shared');
    expect(run1!.taskIds).toEqual(['task-1']);
    expect(
      run1!.turns.flatMap((turn) => turn.steps.map((step) => step.model_call.span_id)),
    ).toEqual(['call-run-1']);
    expect(run1!.spanSummaries.map((span) => span.spanId).sort()).toEqual([
      'call-run-1',
      'session-root',
    ]);
    expect(run1!.traceGroups[0]?.rootSpanId).toBe('session-root');

    expect(run2).not.toBeNull();
    expect(
      run2!.turns.flatMap((turn) => turn.steps.map((step) => step.model_call.span_id)),
    ).toEqual(['call-run-2']);
    expect(run2!.spanSummaries.map((span) => span.spanId).sort()).toEqual([
      'call-run-2',
      'session-root',
    ]);
    expect(run2!.traceGroups[0]?.rootSpanId).toBe('session-root');
  });
});
