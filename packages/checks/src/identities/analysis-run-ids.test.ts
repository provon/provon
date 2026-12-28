import { describe, expect, it } from 'vitest';
import {
  hashCheckRunJobId,
  hashCheckRunScopeKey,
  hashBackfillJobId,
  hashBackfillScopeKey,
  hashBackfillRevision,
  hashCheckBackfillRequestId,
  createCheckBackfillRequestKey,
  hashAnalysisRevisionKey,
  hashCheckRuleSetRevision,
  hashConversationActivitySnapshotKey,
  hashAnalysisSpanId,
  hashAnalysisTargetKey,
} from './analysis-run-ids.js';

describe('rule analysis run identities (frozen vectors)', () => {
  it('analysis job id and scope key', () => {
    expect(hashCheckRunJobId('proj-1', 'conv-1', 'rev-1')).toBe('ckrj3qnbqxdj38aeh');
    expect(hashCheckRunScopeKey('proj-1', 'conv-1')).toBe('ckrc2xro5m5tkfzm6');
  });

  it('telemetry span id and analysis target id', () => {
    expect(hashAnalysisSpanId('job-1', 'trace-1', '1')).toBe('ckas2bz31d1icuiu0');
    expect(hashAnalysisTargetKey(['rule-1', 'rule-2'])).toBe('ckat17p0hhugkif0o');
  });

  it('analysis revision key binds snapshot revision / rule-set revision / policy version', () => {
    expect(hashAnalysisRevisionKey('snap-rev', 'ruleset-rev', 'cdp-v5')).toBe('ckrv15ig1coorcwmy');
  });

  it('rule-set revision key derives from normalized rule JSON', () => {
    expect(hashCheckRuleSetRevision('[{"id":"r1"}]')).toBe('ckrs08u12v7at2l9t');
  });
});

describe('backfill task identities (frozen vectors)', () => {
  it('backfill job id and scope key', () => {
    expect(hashBackfillJobId('bf-1', 'rev-2')).toBe('ckbj2cka30j5sux09');
    expect(hashBackfillScopeKey('proj-1', 'check.backfill', 'bf-1')).toBe('ckbs27wyr4bkakjju');
  });

  it('on the first page without a cursor both cursor parts equal start', () => {
    expect(hashBackfillRevision('bf-1', 0, null)).toBe('ckbv2dc2qewxly7rf');
  });

  it('backfill request id binds project / rule / idempotency key', () => {
    expect(hashCheckBackfillRequestId('proj-1', 'rule-1', 'backfill-request-1')).toBe(
      'ckdb092kr8f0li2zc',
    );
  });

  it('the backfill idempotency key is a generated id matching prefix + 32 hex layout', () => {
    expect(createCheckBackfillRequestKey()).toMatch(/^ckbq[0-9a-f]{32}$/);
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
    ).toBe('ckac1o0ctaiblvkd9');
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
