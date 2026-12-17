import { describe, expect, it, vi } from 'vitest';
import {
  collectGuardrailOwnedTraceIds,
  GuardrailFindingRecorder,
} from './guardrail-finding-recorder.js';
import type { RuleStore } from '@provon/rules';
import type { FindingCommandStore } from '@provon/diagnostics/findings/store';

function guardMatchSpan(overrides: Record<string, unknown> = {}) {
  return {
    trace_id: 'trace-1',
    span_id: 'span-1',
    start_ms: 1_700_000_000_000,
    conversation_id: 'conv-1',
    events: [
      {
        name: 'provon.guard.match',
        time_ms: 1_700_000_000_000,
        attributes: {
          'provon.guard.plugin.id': 'provon.guard.pii',
          'provon.guard.action': 'block',
          'provon.guard.direction': 'input',
          'provon.guard.category': 'email',
        },
      },
    ],
    ...overrides,
  } as never;
}

function recorderWith(options: {
  rules: Array<{ id: string; enabled: boolean; recordDestination?: 'trace' | 'finding' }>;
  spans?: unknown[];
}) {
  const listRules = vi.fn(async () =>
    options.rules.map((rule) => ({
      owner: 'enforcement',
      rule: {
        id: rule.id,
        key: rule.id,
        enabled: rule.enabled,
        recordDestination: rule.recordDestination,
      },
    })),
  );
  const recordFindingAnalysis = vi.fn(async () => [{ id: 'find-1' }]);
  const listTraceSpans = vi.fn(async () => options.spans ?? [guardMatchSpan()]);
  const ruleStore = { listRules } as unknown as RuleStore;
  const findingStore = { recordFindingAnalysis } as unknown as FindingCommandStore;
  const recorder = new GuardrailFindingRecorder({
    ruleStore,
    findingStore,
    spanReader: { listTraceSpans },
    now: () => 1_700_000_001_000,
  });
  return { recorder, recordFindingAnalysis, listTraceSpans };
}

describe('GuardrailFindingRecorder', () => {
  it('records a deterministic finding only for finding-destination enabled rules', async () => {
    const { recorder, recordFindingAnalysis } = recorderWith({
      rules: [
        { id: 'provon.guard.pii', enabled: true, recordDestination: 'finding' },
        { id: 'provon.guard.word-list', enabled: true, recordDestination: 'trace' },
        { id: 'provon.guard.secret-leak', enabled: false, recordDestination: 'finding' },
      ],
    });

    const result = await recorder.recordTraces('project_1', ['trace-1']);
    expect(result).toEqual({
      tracesScanned: 1,
      factsMatched: 1,
      findingsRecorded: 1,
    });
    expect(recordFindingAnalysis).toHaveBeenCalledTimes(1);
    const input = recordFindingAnalysis.mock.calls[0]![1];
    expect(input.conversationId).toBe('conv-1');
    expect(input.findings).toHaveLength(1);
    const finding = input.findings[0]!.finding;
    expect(finding.categoryKey).toBe('safety-policy-block');
    expect(finding.admissionSource).toBe('deterministic');
    expect(finding.severity).toBe('high');
    expect(finding.traceId).toBe('trace-1');
    expect(finding.metadata).toMatchObject({ ruleId: 'provon.guard.pii', action: 'block' });
    expect(finding.evidenceRefs[0]?.location?.spanId).toBe('span-1');
  });

  it('skips when no rule opts into findings', async () => {
    const { recorder, recordFindingAnalysis } = recorderWith({
      rules: [{ id: 'provon.guard.pii', enabled: true }],
    });
    const result = await recorder.recordTraces('project_1', ['trace-1']);
    expect(result.factsMatched).toBe(0);
    expect(recordFindingAnalysis).not.toHaveBeenCalled();
  });

  it('ignores traces without matching facts', async () => {
    const { recorder } = recorderWith({
      rules: [{ id: 'provon.guard.pii', enabled: true, recordDestination: 'finding' }],
      spans: [],
    });
    const result = await recorder.recordTraces('project_1', ['trace-1']);
    expect(result).toEqual({ tracesScanned: 1, factsMatched: 0, findingsRecorded: 0 });
  });

  it('returns early for empty trace ids', async () => {
    const { recorder, recordFindingAnalysis } = recorderWith({ rules: [] });
    await expect(recorder.recordTraces('project_1', [])).resolves.toEqual({
      tracesScanned: 0,
      factsMatched: 0,
      findingsRecorded: 0,
    });
    expect(recordFindingAnalysis).not.toHaveBeenCalled();
  });

  function multiTraceHarness(traceSpans: Record<string, unknown[]>) {
    const rules = [{ id: 'provon.guard.pii', enabled: true, recordDestination: 'finding' }];
    const listRules = vi.fn(async () =>
      rules.map((rule) => ({
        owner: 'enforcement',
        rule: {
          id: rule.id,
          key: rule.id,
          enabled: rule.enabled,
          recordDestination: rule.recordDestination,
        },
      })),
    );
    const recordFindingAnalysis = vi.fn(async () => [{ id: 'find-1' }]);
    const listTraceSpans = vi.fn(
      async (_projectId: string, traceId: string) => traceSpans[traceId] ?? [],
    );
    const ruleStore = { listRules } as unknown as RuleStore;
    const findingStore = { recordFindingAnalysis } as unknown as FindingCommandStore;
    const recorder = new GuardrailFindingRecorder({
      ruleStore,
      findingStore,
      spanReader: { listTraceSpans },
      now: () => 1_700_000_001_000,
    });
    return { recorder, recordFindingAnalysis, listTraceSpans, ruleStore };
  }

  it('clusters the same rule issue across traces into one Finding identity', async () => {
    const harness = multiTraceHarness({
      'trace-1': [guardMatchSpan({ trace_id: 'trace-1', span_id: 'span-1' })],
      'trace-2': [
        guardMatchSpan({ trace_id: 'trace-2', span_id: 'span-2', conversation_id: 'conv-2' }),
      ],
    });
    await harness.recorder.recordTraces('project_1', ['trace-1', 'trace-2']);
    expect(harness.recordFindingAnalysis).toHaveBeenCalledTimes(2);
    const fingerprints = harness.recordFindingAnalysis.mock.calls.map(
      (call) => call[1].findings[0].finding.clusterFingerprint,
    );
    const ids = harness.recordFindingAnalysis.mock.calls.map(
      (call) => call[1].findings[0].finding.id,
    );
    expect(fingerprints[0]).toBe(fingerprints[1]);
    expect(ids[0]).toBe(ids[1]);
  });

  it('is idempotent when the same trace is reprocessed', async () => {
    const harness = multiTraceHarness({ 'trace-1': [guardMatchSpan()] });
    await harness.recorder.recordTraces('project_1', ['trace-1']);
    await harness.recorder.recordTraces('project_1', ['trace-1']);
    const first = harness.recordFindingAnalysis.mock.calls[0]![1];
    const second = harness.recordFindingAnalysis.mock.calls[1]![1];
    expect(second.analysisRevision).toBe(first.analysisRevision);
    expect(second.findings[0].observationFingerprint).toBe(
      first.findings[0].observationFingerprint,
    );
    expect(second.findings[0].finding.detectedAt).toBe(first.findings[0].finding.detectedAt);
  });

  it('collects only traces owned by finding-destination guardrail rules', async () => {
    const listRules = vi.fn(async () => [
      {
        owner: 'enforcement',
        rule: {
          id: 'provon.guard.pii',
          key: 'provon.guard.pii',
          enabled: true,
          recordDestination: 'finding',
        },
      },
      {
        owner: 'enforcement',
        rule: {
          id: 'provon.guard.word-list',
          key: 'provon.guard.word-list',
          enabled: true,
          recordDestination: 'trace',
        },
      },
    ]);
    const listTraceSpans = vi.fn(async (_p: string, traceId: string) => {
      if (traceId === 'trace-pii') return [guardMatchSpan({ trace_id: 'trace-pii' })];
      if (traceId === 'trace-word')
        return [
          guardMatchSpan({
            trace_id: 'trace-word',
            events: [
              {
                name: 'provon.guard.match',
                time_ms: 1_700_000_000_000,
                attributes: {
                  'provon.guard.plugin.id': 'provon.guard.word-list',
                  'provon.guard.action': 'block',
                },
              },
            ],
          }),
        ];
      return [];
    });
    const owned = await collectGuardrailOwnedTraceIds({
      ruleStore: { listRules } as unknown as RuleStore,
      spanReader: { listTraceSpans },
      projectId: 'project_1',
      traceIds: ['trace-pii', 'trace-word', 'trace-missing'],
    });
    expect([...owned]).toEqual(['trace-pii']);
  });
});
