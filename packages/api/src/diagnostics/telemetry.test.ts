import { describe, expect, it, vi } from 'vitest';
import { createDiagnosticRunTask } from './tasks.js';
import type { TraceStore } from '@provon/observability/trace/store';
import type { DiagnosticRunRecord } from './run-record.js';
import { TraceStoreDiagnosticRunRecorder } from './telemetry.js';

const TEST_PROJECT_ID = 'protest';

function input(overrides: Partial<DiagnosticRunRecord> = {}): DiagnosticRunRecord {
  return {
    job: createDiagnosticRunTask({
      projectId: TEST_PROJECT_ID,
      conversationId: 'conversation-1',
      ruleIds: ['rule-1'],
      traceIds: ['trace-1'],
      revision: 'activity-1',
      evidenceSnapshotRef: 'snapshot-ref-1',
      evidenceSnapshotRevision: 'activity-revision-1',
      activityWatermark: 200,
      origin: 'automatic',
      availableAt: 200,
      createdAt: 100,
    }),
    attempt: 2,
    startedAt: 300,
    finishedAt: 350,
    status: 'skipped',
    traceIds: ['trace-2', 'trace-1', 'trace-1'],
    skipReason: 'keyword_mismatch',
    resultCount: 0,
    analysisPerformed: true,
    ...overrides,
  };
}
function traceStore() {
  const appendSpans = vi.fn(async () => undefined);
  const getTraceRootSpanIds = vi.fn(
    async (_projectId: string, traceIds: readonly string[]) =>
      new Map(traceIds.map((traceId) => [traceId, `root:${traceId}`])),
  );
  return {
    appendSpans,
    getTraceRootSpanIds,
    store: { appendSpans, getTraceRootSpanIds } as unknown as TraceStore,
  };
}
describe('TraceStoreDiagnosticRunRecorder', () => {
  it('attaches one execution span to every source trace with concrete rule attribution', async () => {
    const t = traceStore();
    await new TraceStoreDiagnosticRunRecorder(t.store).record(input());
    expect(t.appendSpans).toHaveBeenCalledOnce();
    const writes = t.appendSpans.mock.calls[0]![1];
    expect(writes).toHaveLength(2);
    expect(writes.map((write) => write.sourceSpan.trace_id)).toEqual(['trace-1', 'trace-2']);
    expect(writes[0].sourceSpan).toMatchObject({
      conversation_id: 'conversation-1',
      parent_span_id: 'root:trace-1',
      name: 'provon.diagnostic.rule.run',
      scope_name: 'provon.diagnostics',
      status: 'OK',
      attributes: {
        'provon.analysis.job.kind': 'diagnostic.rule',
        'provon.analysis.target.kind': 'rules',
        'provon.analysis.target.ids': ['rule-1'],
        'provon.analysis.performed': true,
      },
    });
  });
  it('emits an error span even when root span resolution is unavailable', async () => {
    const t = traceStore();
    t.getTraceRootSpanIds.mockRejectedValue(new Error('unavailable'));
    await new TraceStoreDiagnosticRunRecorder(t.store).record(
      input({
        status: 'failed',
        errorMessage: 'execution failed',
        traceIds: ['trace-1'],
        analysisPerformed: false,
      }),
    );
    expect(t.appendSpans.mock.calls[0]![1][0].sourceSpan).toMatchObject({
      parent_span_id: null,
      status: 'ERROR',
      attributes: { 'exception.message': 'execution failed', 'provon.analysis.performed': false },
    });
  });
  it('does not write spans without source trace ids', async () => {
    const t = traceStore();
    await new TraceStoreDiagnosticRunRecorder(t.store).record(input({ traceIds: [] }));
    expect(t.appendSpans).not.toHaveBeenCalled();
  });
});
