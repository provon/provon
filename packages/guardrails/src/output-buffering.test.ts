import { describe, expect, it } from 'vitest';
import { segmentBufferLimits, usesSegmentOutputBuffering } from './output-buffering.js';
import type { GuardrailRule } from './types.js';

describe('segment-buffered output guardrails', () => {
  const segmentPlugin: GuardrailRule = {
    id: 'provon.guard.pii',
    enabled: true,
    config: { action: 'block', directions: ['output'], streamMode: 'segment' },
  };
  it('opts into buffering only under enforce with an explicit segment rule', () => {
    expect(usesSegmentOutputBuffering({ posture: 'enforce', plugins: [segmentPlugin] })).toBe(true);
    expect(
      usesSegmentOutputBuffering({
        posture: 'enforce',
        plugins: [
          {
            id: 'provon.guard.pii',
            enabled: true,
            config: { action: 'block', directions: ['output'] },
          },
        ],
      }),
    ).toBe(false);
    expect(usesSegmentOutputBuffering({ posture: 'audit', plugins: [segmentPlugin] })).toBe(false);
    expect(usesSegmentOutputBuffering({ plugins: [segmentPlugin] })).toBe(false);
  });
  it('takes the tightest configured byte and time caps', () => {
    const limits = segmentBufferLimits([
      {
        id: 'provon.guard.pii',
        enabled: true,
        config: {
          streamMode: 'segment',
          maxSegmentBytes: 1024,
          maxSegmentDurationMs: 5000,
        },
      },
      {
        id: 'provon.guard.secret-leak',
        enabled: true,
        config: {
          streamMode: 'segment',
          maxSegmentBytes: 2048,
          maxSegmentDurationMs: 2000,
        },
      },
      // Chunk-mode rules do not influence the buffered caps.
      { id: 'provon.guard.pii', enabled: true, config: { maxSegmentBytes: 1 } },
    ]);
    expect(limits).toEqual({ maxBytes: 1024, maxMs: 2000 });
  });
});
