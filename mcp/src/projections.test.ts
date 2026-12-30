import { describe, expect, it } from 'vitest';
import type {
  ConversationSpanForestRow,
  ConversationSummaryRow,
  CheckRuleRow,
  GuardrailProfileRow,
  TraceOverviewRow,
  TraceStatsRow,
  TraceSummaryRow,
} from './client.js';
import {
  TOOL_PREVIEW_MAX_CHARS,
  normalizeTraceStatus,
  projectConversationDetail,
  projectConversationSummary,
  projectCheckRule,
  projectGuardrailProfile,
  projectSpanContent,
  projectTraceDetail,
  projectTraceStats,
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
  status: 'ERROR',
  conversation_id: 'cnv_1',
  user_id: 'usr_1',
  models: ['gpt-5'],
  providers: ['openai'],
  total_tokens: 1200,
  total_cost_usd: 0.03,
  input_preview: 'x'.repeat(TOOL_PREVIEW_MAX_CHARS + 20),
  output_preview: 'It shipped.',
  guardrail_hits: { pii: 2 },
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
    spanType: 'inference',
    userId: 'usr_1',
    conversationId: 'cnv_1',
  },
  spanSummaries: [
    {
      traceId: 'trc_1',
      spanId: 'spn_root',
      parentSpanId: null,
      name: 'checkout',
      kind: 'server',
      startMs: 100,
      endMs: 250,
      status: 'UNSET',
      totalCostUsd: 0.02,
      inputTokens: 100,
      outputTokens: 20,
      modelId: 'gpt-5',
      providerName: 'openai',
    },
  ],
  hasMoreSpans: true,
  nextSpanCursor: 'span-cursor',
  totalSpanCount: 8,
};

const conversationRow: ConversationSummaryRow = {
  conversation_id: 'cnv_1',
  started_at: 100,
  finished_at: 300,
  duration_ms: 200,
  trace_count: 3,
  span_count: 12,
  error_span_count: 2,
  status: 'OK',
  primary_user_id: 'usr_1',
  user_ids: ['usr_1'],
  models: ['gpt-5'],
  total_tokens: 900,
  total_cost_usd: 0.04,
  input_preview: 'Where is my order?',
  output_preview: 'y'.repeat(TOOL_PREVIEW_MAX_CHARS + 5),
};

const forest: ConversationSpanForestRow = {
  conversationId: 'cnv_1',
  traceGroups: [
    {
      traceId: 'trc_1',
      rootSpanId: 'spn_root',
      rootSpanName: 'checkout',
      startedAt: 100,
      turnNumber: 1,
    },
  ],
  spanSummaries: overview.spanSummaries,
  totalSpanCount: 1,
  expectedSpanCount: 3,
  spansTruncated: true,
  hasMoreTraces: true,
  nextCursor: 'older-turns',
};

const statsRow: TraceStatsRow = {
  start_ms: 1,
  end_ms: 2,
  bucket_ms: 3,
  buckets: [{ bucket_start_ms: 1, trace_count: 5, error_trace_count: 2 }],
  issue_counts: { all: 5, errors: 2, guardrails: 1 },
};

describe('trace projections', () => {
  it('normalizes status and caps previews in list summaries', () => {
    const summary = projectTraceSummary(traceRow);
    expect(summary.status).toBe('error');
    expect(summary.inputPreview).toHaveLength(TOOL_PREVIEW_MAX_CHARS + 1);
    expect(summary.inputPreview?.endsWith('…')).toBe(true);
    expect(summary.outputPreview).toBe('It shipped.');
    expect(summary.guardrailHits).toEqual({ pii: 2 });
  });

  it('defaults missing guardrail hits to an empty map', () => {
    const { guardrail_hits: _ignored, ...withoutHits } = traceRow;
    expect(projectTraceSummary(withoutHits).guardrailHits).toEqual({});
  });

  it('projects an overview with paging metadata and normalized span status', () => {
    const detail = projectTraceDetail(overview);
    expect(detail).toMatchObject({
      truncated: true,
      nextCursor: 'span-cursor',
      totalSpanCount: 8,
    });
    expect(detail?.spans).toEqual([
      {
        traceId: 'trc_1',
        spanId: 'spn_root',
        parentSpanId: null,
        name: 'checkout',
        kind: 'server',
        startMs: 100,
        endMs: 250,
        status: 'unknown',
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

  it('truncates long span content strings and reports the truncation', () => {
    const content = projectSpanContent(
      {
        trace_id: 'trc_1',
        span_id: 'spn_1',
        attributes: { 'gen_ai.input.messages': 'z'.repeat(100) },
        events: [{ body: 'short' }],
      },
      50,
    );

    expect(content.truncated).toBe(true);
    expect(content.contentLimit).toBe(50);
    expect(content.span).toEqual({
      trace_id: 'trc_1',
      span_id: 'spn_1',
      attributes: { 'gen_ai.input.messages': `${'z'.repeat(50)}…[truncated 50 chars]` },
      events: [{ body: 'short' }],
    });
  });

  it('leaves short span content untouched', () => {
    const content = projectSpanContent({ input: 'hello' }, 50);
    expect(content.truncated).toBe(false);
    expect(content.span).toEqual({ input: 'hello' });
  });
});

describe('conversation projections', () => {
  it('projects a conversation summary with a normalized status and capped previews', () => {
    const summary = projectConversationSummary(conversationRow);
    expect(summary.status).toBe('ok');
    expect(summary.outputPreview).toHaveLength(TOOL_PREVIEW_MAX_CHARS + 1);
  });

  it('projects the conversation span forest', () => {
    expect(projectConversationDetail(forest)).toMatchObject({
      conversationId: 'cnv_1',
      traceGroups: [{ traceId: 'trc_1', rootSpanName: 'checkout', turnNumber: 1 }],
      totalSpanCount: 1,
      expectedSpanCount: 3,
      spansTruncated: true,
      hasMoreTraces: true,
      nextCursor: 'older-turns',
    });
    expect(projectConversationDetail(forest).spans[0]?.traceId).toBe('trc_1');
  });
});

describe('trace stats projection', () => {
  it('converts bucket and issue counts to camelCase', () => {
    expect(projectTraceStats(statsRow)).toEqual({
      startMs: 1,
      endMs: 2,
      bucketMs: 3,
      buckets: [{ bucketStartMs: 1, traceCount: 5, errorTraceCount: 2 }],
      issueCounts: { all: 5, errors: 2, guardrails: 1 },
    });
  });
});

describe('guardrail projections', () => {
  it('keeps the mode and rule summary without rule parameters', () => {
    const profile: GuardrailProfileRow = {
      schema: 'provon.guardrails/v1',
      mode: 'audit',
      parallelChecks: true,
      rules: [
        {
          rule: 'pii',
          enabled: true,
          action: 'transform',
          params: { categories: ['email'] },
        },
        { rule: 'secret_leak', enabled: false, action: 'block' },
      ],
    };

    expect(projectGuardrailProfile(profile)).toEqual({
      mode: 'audit',
      parallelChecks: true,
      rules: [
        { rule: 'pii', enabled: true, action: 'transform' },
        { rule: 'secret_leak', enabled: false, action: 'block' },
      ],
    });
  });
});

describe('check rule projection', () => {
  it('omits rule configuration unless requested', () => {
    const rule: CheckRuleRow = {
      id: 'ckrl_1',
      key: 'file-naming',
      name: 'Code file naming',
      description: 'Check that source file names follow the naming convention.',
      status: 'enabled',
      configuration: { key: 'file-naming', convention: 'kebab-case' },
    };

    expect(projectCheckRule(rule)).toEqual({
      id: 'ckrl_1',
      key: 'file-naming',
      name: 'Code file naming',
      description: 'Check that source file names follow the naming convention.',
      status: 'enabled',
    });
    expect(projectCheckRule(rule, true).configuration).toEqual(rule.configuration);
  });
});

describe('normalizeTraceStatus', () => {
  it('maps OTel status codes onto the filter vocabulary', () => {
    expect(normalizeTraceStatus('OK')).toBe('ok');
    expect(normalizeTraceStatus('ERROR')).toBe('error');
    expect(normalizeTraceStatus('UNSET')).toBe('unknown');
  });
});
