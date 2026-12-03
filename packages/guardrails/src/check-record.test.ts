import { describe, expect, it, vi } from 'vitest';
import { evaluateInputGuardrails } from './input.js';
import { prepareOutputGuardrails, reviewOutputGuardrails } from './output-review.js';
import { guardrailCheckRecord } from './check-record.js';
import { guardrailCheckEvents } from './telemetry.js';
import type { GuardrailCheckRecord } from './types.js';

describe('guardrail check records', () => {
  it('records passes, locations and time without raw inspected values', async () => {
    const records: GuardrailCheckRecord[] = [];
    await evaluateInputGuardrails({
      config: { mode: 'audit' },
      rules: [
        { id: 'provon.guard.pii', enabled: true, config: { action: 'block' } },
        { id: 'provon.guard.word-list', enabled: true, config: { words: ['not-present'] } },
      ],
      bodyText: '{"messages":[{"content":"ada@example.com"}]}',
      body: { messages: [{ content: 'ada@example.com' }] },
      endpoint: 'chat-completions',
      now: () => 12,
      resolveContextWindow: async () => null,
      onCheck: (record) => records.push(record),
    });
    expect(records.map((item) => item.outcome)).toEqual(['match', 'pass']);
    expect(records[0]).toMatchObject({
      location: { path: '/messages/0/content', start: 0, end: 15 },
      action: 'audit',
      wouldAction: 'block',
      durationMs: 0,
    });
    expect(JSON.stringify(guardrailCheckEvents(records))).not.toContain('ada@example.com');
  });
  it('distinguishes missing instructions from a passing output check', async () => {
    const records: GuardrailCheckRecord[] = [];
    const config = { mode: 'enforce' as const };
    await reviewOutputGuardrails({
      config,
      checks: prepareOutputGuardrails(config, [
        { id: 'provon.guard.system-prompt-leak', enabled: true, config: { action: 'block' } },
      ]).checks,
      bodyText: 'hello',
      candidate: 'hello',
      requestBody: null,
      endpoint: 'responses',
      bufferedStream: false,
      now: () => 10,
      resolveContextWindow: async () => null,
      onCheck: (record) => records.push(record),
    });
    expect(records[0]).toMatchObject({
      status: 'not_evaluated',
      outcome: null,
      reason: 'missing_system_prompt',
    });
  });
  it('does not infer failures from arbitrary reason substrings', () => {
    const check = prepareOutputGuardrails({ mode: 'enforce' }, [
      { id: 'provon.guard.pii', enabled: true },
    ]).checks[0]!;
    const sample = {
      direction: 'output' as const,
      candidate: '',
      bodyText: '',
      requestBody: null,
      endpoint: null,
      bufferedStream: false,
    };
    expect(
      guardrailCheckRecord(
        check,
        sample,
        {
          status: 'checked',
          decisions: [
            {
              pluginId: check.pluginId,
              direction: 'output',
              action: 'audit',
              evidence: { 'provon.guard.schema.reason': 'json_parse_failed' },
            },
          ],
        },
        2,
        5,
      ),
    ).toMatchObject({ status: 'checked', outcome: 'match', durationMs: 3 });
    expect(guardrailCheckRecord(check, sample, null, 2, 1)).toMatchObject({
      status: 'error',
      outcome: 'error',
      durationMs: 0,
    });
  });
  it('records a fail-open model error rather than pass', async () => {
    const records: GuardrailCheckRecord[] = [];
    const invokeModel = vi.fn(async () => {
      throw new Error('offline');
    });
    const config = { mode: 'enforce' as const };
    await reviewOutputGuardrails({
      config,
      checks: prepareOutputGuardrails(config, [
        {
          id: 'provon.guard.content-safety',
          enabled: true,
          config: { action: 'block', model: 'm', onCheckerError: 'open' },
        },
      ]).checks,
      bodyText: 'hello',
      candidate: 'hello',
      requestBody: null,
      endpoint: 'responses',
      bufferedStream: false,
      now: () => 10,
      resolveContextWindow: async () => null,
      invokeModel,
      onCheck: (record) => records.push(record),
    });
    expect(records[0]).toMatchObject({
      status: 'checked',
      outcome: 'error',
      reason: 'content_safety_checker_unavailable',
      action: 'audit',
    });
  });
});
