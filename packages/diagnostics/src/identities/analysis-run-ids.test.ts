import { describe, expect, it } from 'vitest';
import {
  hashDiagnosticRunJobId,
  hashDiagnosticRunScopeKey,
  hashBackfillJobId,
  hashBackfillScopeKey,
  hashBackfillRevision,
  hashDiagnosticBackfillRequestId,
  createDiagnosticBackfillRequestKey,
  hashAnalysisRevisionKey,
  hashDiagnosticRuleSetRevision,
  hashConversationActivitySnapshotKey,
  hashAnalysisSpanId,
  hashAnalysisTargetKey,
} from './analysis-run-ids.js';

describe('rule analysis run identities (frozen vectors)', () => {
  it('analysis job id and scope key', () => {
    expect(hashDiagnosticRunJobId('proj-1', 'conv-1', 'rev-1')).toBe('dgrj3qnbqxdj38aeh');
    expect(hashDiagnosticRunScopeKey('proj-1', 'conv-1')).toBe('dgrc2xro5m5tkfzm6');
  });

  it('telemetry span id and analysis target id', () => {
    expect(hashAnalysisSpanId('job-1', 'trace-1', '1')).toBe('dgas2bz31d1icuiu0');
    expect(hashAnalysisTargetKey(['rule-1', 'rule-2'])).toBe('dgat17p0hhugkif0o');
  });

  it('analysis revision key binds snapshot revision / rule-set revision / policy version', () => {
    expect(hashAnalysisRevisionKey('snap-rev', 'ruleset-rev', 'cdp-v5')).toBe('dgrv15ig1coorcwmy');
  });

  it('rule-set revision key derives from normalized rule JSON', () => {
    expect(hashDiagnosticRuleSetRevision('[{"id":"r1"}]')).toBe('dgrs08u12v7at2l9t');
  });
});

describe('backfill task identities (frozen vectors)', () => {
  it('backfill job id and scope key', () => {
    expect(hashBackfillJobId('bf-1', 'rev-2')).toBe('dgbj2cka30j5sux09');
    expect(hashBackfillScopeKey('proj-1', 'diagnostic.backfill', 'bf-1')).toBe('dgbs1jo1y6uw1bjyr');
  });

  it('on the first page without a cursor both cursor parts equal start', () => {
    expect(hashBackfillRevision('bf-1', 0, null)).toBe('dgbv2dc2qewxly7rf');
  });

  it('backfill request id binds project / rule / idempotency key', () => {
    expect(hashDiagnosticBackfillRequestId('proj-1', 'rule-1', 'backfill-request-1')).toBe(
      'dgdb092kr8f0li2zc',
    );
  });

  it('the backfill idempotency key is a generated id matching prefix + 32 hex layout', () => {
    expect(createDiagnosticBackfillRequestKey()).toMatch(/^dgbq[0-9a-f]{32}$/);
  });
});

describe('conversation activity snapshot key', () => {
  it('single-trace frozen value', () => {
    expect(
      hashConversationActivitySnapshotKey({
        conversationId: 'conv-1',
        lastActivityAt: 1735689600000,
        traceIds: ['trace-1'],
      }),
    ).toBe('dgac1o0ctaiblvkd9');
  });

  it('the trace list normalizes so input order does not affect the result', () => {
    const base = { conversationId: 'conv-1', lastActivityAt: 1735689600000 };
    const shuffled = hashConversationActivitySnapshotKey({
      ...base,
      traceIds: ['trace-2', 'trace-1', ' trace-1 ', ''],
    });
    const sorted = hashConversationActivitySnapshotKey({
      ...base,
      traceIds: ['trace-1', 'trace-2'],
    });
    expect(shuffled).toBe(sorted);
  });
});
