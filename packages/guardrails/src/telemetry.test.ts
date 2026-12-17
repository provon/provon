import { describe, expect, it } from 'vitest';
import {
  guardrailAttributes,
  guardrailEvents,
  guardrailParallelChecksAttributes,
} from './telemetry.js';

describe('guardrail telemetry events', () => {
  it('projects layer, cache and parallel check evidence into span events', () => {
    const events = guardrailEvents(
      [
        {
          pluginId: 'provon.guard.injection',
          action: 'block',
          direction: 'input',
          category: 'indirect_injection',
          evidence: {
            'provon.guard.injection.layer': 'llm_checker',
            'provon.guard.injection.scope': 'tool_result',
            'provon.guard.cached': true,
            'provon.guard.parallel': 'blocked_after_upstream',
          },
        },
      ],
      12,
    );
    expect(events).toEqual([
      expect.objectContaining({
        name: 'provon.guard.match',
        time_ms: 12,
        attributes: expect.objectContaining({
          'provon.guard.plugin.id': 'provon.guard.injection',
          'provon.guard.category': 'indirect_injection',
          'provon.guard.injection.layer': 'llm_checker',
          'provon.guard.injection.scope': 'tool_result',
          'provon.guard.cached': true,
          'provon.guard.parallel': 'blocked_after_upstream',
        }),
      }),
    ]);
    // Evidence never carries inspected text.
    expect(JSON.stringify(events)).not.toMatch(/ignore|instruction/i);
  });

  it('does not count a response-buffer failure as a policy match', () => {
    const decisions = [
      {
        pluginId: 'provon.guard.tool-call-denylist',
        action: 'audit' as const,
        direction: 'output' as const,
        metric: 'guardrail_response_buffer',
        evidence: { 'provon.guard.buffer': 'buffer_incomplete' },
      },
    ];
    expect(guardrailEvents(decisions, 12)).toEqual([]);
    // Buffer failures are not policy matches and no global mode attribute is
    // emitted anymore, so the attribute set is empty.
    expect(guardrailAttributes({ decisions })).toEqual({});
    expect(guardrailAttributes({ decisions })).not.toHaveProperty('provon.guard.mode');
  });

  it('projects the representative action without a global mode attribute', () => {
    const decisions = [
      {
        pluginId: 'provon.guard.pii',
        action: 'block' as const,
        direction: 'output' as const,
        metric: 'pii_match',
      },
    ];
    const attributes = guardrailAttributes({ decisions });
    expect(attributes).toMatchObject({
      'provon.guard.triggered': true,
      'provon.guard.action': 'block',
      'provon.guard.plugin.id': 'provon.guard.pii',
    });
    expect(attributes).not.toHaveProperty('provon.guard.mode');
  });

  it('projects slow-gate parallel outcomes with the stable provon.guard.parallel keys', () => {
    expect(
      guardrailParallelChecksAttributes({ raced: true, barrierReason: null, failOpen: false }),
    ).toEqual({
      'provon.guard.parallel.raced': true,
      'provon.guard.parallel.fail_open': false,
    });
    expect(
      guardrailParallelChecksAttributes({
        raced: false,
        barrierReason: 'transform_rule',
        failOpen: true,
      }),
    ).toEqual({
      'provon.guard.parallel.raced': false,
      'provon.guard.parallel.barrier_reason': 'transform_rule',
      'provon.guard.parallel.fail_open': true,
    });
    expect(guardrailParallelChecksAttributes(null)).toEqual({});
  });
});
