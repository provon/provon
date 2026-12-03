import { describe, expect, it } from 'vitest';
import type { FindingRow, TraceOverviewRow, TraceSummaryRow } from './client.js';
import {
  projectFindingDetail,
  projectFindingSummary,
  projectTraceDetail,
  projectTraceSummary,
} from './projections.js';

const traceRow: TraceSummaryRow = {
  trace_id: 'trc_1',
  root_span_name: 'checkout',
  started_at: 100,
  finished_at: 250,
  duration_ms: 150,
  span_count: 4,
  error_span_count: 1,
  status: 'error',
  conversation_id: 'cnv_1',
  user_id: 'usr_1',
  models: ['gpt-5'],
  providers: ['openai'],
  total_tokens: 1200,
  total_cost_usd: 0.03,
  input_preview: 'Where is my order?',
  output_preview: 'It shipped.',
};

const overview: TraceOverviewRow = {
  summary: {
    traceId: 'trc_1',
    rootSpanId: 'spn_root',
    rootSpanName: 'checkout',
    startMs: 100,
    endMs: 250,
    durationMs: 150,
    spanCount: 2,
    errorSpanCount: 0,
    totalCostUsd: 0.02,
    environment: 'production',
    modelId: 'gpt-5',
    providerName: 'openai',
    userId: 'usr_1',
    conversationId: 'cnv_1',
  },
  spanSummaries: [
    {
      spanId: 'spn_root',
      parentSpanId: null,
      name: 'checkout',
      kind: 'server',
      startMs: 100,
      endMs: 250,
      status: 'ok',
      totalCostUsd: 0.02,
      inputTokens: 100,
      outputTokens: 20,
      modelId: 'gpt-5',
      providerName: 'openai',
    },
  ],
  hasMoreSpans: true,
};

const findingRow: FindingRow = {
  id: 'fnd_1',
  title: 'Missing verification',
  summary: 'The agent answered without checking the order.',
  severity: 'high',
  diagnosticScore: 0.9,
  diagnosticConfidence: 0.8,
  categoryKey: 'missing-verification',
  reviewStatus: 'unreviewed',
  resolutionStatus: 'unresolved',
  admissionSource: 'model',
  rootCauseSummary: 'No verification step.',
  suggestedFix: 'Verify the order before answering.',
  firstSeenAt: 100,
  lastSeenAt: 300,
  conversationOccurrences: [
    {
      conversationId: 'cnv_1',
      latestTraceId: 'trc_1',
      detectionTimestamps: [200, 300],
      trimmedDetectionCount: 1,
    },
  ],
  evidence: [{ traceId: 'trc_1' }],
  metadata: { source: 'review' },
  createdAt: 100,
  updatedAt: 300,
};

describe('trace projections', () => {
  it('projects a stored summary into the tool shape', () => {
    expect(projectTraceSummary(traceRow)).toEqual({
      traceId: 'trc_1',
      rootSpanName: 'checkout',
      startedAt: 100,
      finishedAt: 250,
      durationMs: 150,
      spanCount: 4,
      errorSpanCount: 1,
      status: 'error',
      conversationId: 'cnv_1',
      userId: 'usr_1',
      models: ['gpt-5'],
      providers: ['openai'],
      totalTokens: 1200,
      totalCostUsd: 0.03,
      inputPreview: 'Where is my order?',
      outputPreview: 'It shipped.',
    });
  });

  it('projects an overview and marks truncation', () => {
    const detail = projectTraceDetail(overview);
    expect(detail?.truncated).toBe(true);
    expect(detail?.spans).toEqual([
      {
        spanId: 'spn_root',
        parentSpanId: null,
        name: 'checkout',
        kind: 'server',
        startMs: 100,
        endMs: 250,
        status: 'ok',
        totalCostUsd: 0.02,
        inputTokens: 100,
        outputTokens: 20,
        modelId: 'gpt-5',
        providerName: 'openai',
      },
    ]);
  });

  it('returns null when the overview has no summary', () => {
    expect(projectTraceDetail({ ...overview, summary: null })).toBeNull();
  });
});

describe('Finding projections', () => {
  it('counts trimmed detections in the summary', () => {
    expect(projectFindingSummary(findingRow)).toMatchObject({
      id: 'fnd_1',
      score: 0.9,
      confidence: 0.8,
      occurrenceCount: 3,
    });
  });

  it('projects evidence, occurrences, and metadata in the detail', () => {
    expect(projectFindingDetail(findingRow)).toMatchObject({
      evidenceRefs: [{ traceId: 'trc_1' }],
      metadata: { source: 'review' },
      conversationOccurrences: [
        {
          conversationId: 'cnv_1',
          latestTraceId: 'trc_1',
          detectionCount: 3,
          lastDetectedAt: 300,
        },
      ],
    });
  });
});
