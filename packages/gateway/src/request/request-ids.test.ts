import { describe, expect, it } from 'vitest';
import { createGatewayRequestId, hashGatewayTraceRootSpanId } from './request-ids.js';

/** Fixed 48-bit millisecond timestamp used for deterministic golden vectors. */
const FIXED_NOW_MS = 1767225600000;
/** All-zero 16-byte random section. */
const ZERO_RANDOM_SEED = Array.from({ length: 16 }, () => 0);
/** Deterministic mixed 16-byte random section. */
const MIXED_RANDOM_SEED = [
  0xa5, 0x7c, 0x1f, 0xe3, 0x09, 0x6b, 0x4d, 0x2e, 0x91, 0xb8, 0x37, 0xc0, 0x5a, 0xf2, 0x84, 0x1d,
];

/** Build deterministic uuid v7 options from a fixed timestamp and random seed. */
function deterministicOptions(seed: number[]) {
  return { msecs: FIXED_NOW_MS, random: Uint8Array.from(seed) };
}

describe('createGatewayRequestId', () => {
  it('emits the gwrq prefix followed by a 32-character v7 hex body', () => {
    const id = createGatewayRequestId();
    expect(id.startsWith('gwrq')).toBe(true);
    expect(id.slice(4)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('carries the RFC 9562 version 7 and variant markers', () => {
    for (let index = 0; index < 200; index += 1) {
      const hex = createGatewayRequestId().slice(4);
      expect(hex[12]).toBe('7');
      expect(Number.parseInt(hex.slice(16, 18), 16) & 0xc0).toBe(0x80);
    }
  });

  it('encodes the current millisecond timestamp in the leading 48 bits', () => {
    const before = Date.now();
    const hex = createGatewayRequestId().slice(4);
    const after = Date.now();
    const timeMs = Number.parseInt(hex.slice(0, 12), 16);
    expect(timeMs).toBeGreaterThanOrEqual(before);
    expect(timeMs).toBeLessThanOrEqual(after);
  });

  it('is unique within the same millisecond window', () => {
    const ids = new Set<string>();
    for (let index = 0; index < 20_000; index += 1) ids.add(createGatewayRequestId());
    expect(ids.size).toBe(20_000);
  });
});

describe('hashGatewayTraceRootSpanId', () => {
  it('reproduces the fixed derived vector for a known trace id', () => {
    expect(hashGatewayTraceRootSpanId('trace-001')).toBe('gwrt1jvov3kprkapq');
  });

  it('keeps the fixed vector stable for a multi-byte trace id', () => {
    expect(hashGatewayTraceRootSpanId('trace-测试😀')).toBe('gwrt3rfivmte0sbts');
  });

  it('reproduces fixed vectors for kana, Hangul, Arabic and accented-Latin trace ids', () => {
    expect(hashGatewayTraceRootSpanId('trace-セッション')).toBe('gwrt1hgq2amp1wy78');
    expect(hashGatewayTraceRootSpanId('trace-대화-로그')).toBe('gwrt1uo3xkbntzehm');
    expect(hashGatewayTraceRootSpanId('trace-مرجع')).toBe('gwrt0hbjwpucs3m14');
    expect(hashGatewayTraceRootSpanId('trace-cafétéria')).toBe('gwrt16vupw7uxdd9z');
  });

  it('is deterministic for the same traceId and renders a fixed-width 13-character digest', () => {
    const first = hashGatewayTraceRootSpanId('trace-001');
    expect(hashGatewayTraceRootSpanId('trace-001')).toBe(first);
    expect(first.slice(4)).toHaveLength(13);
  });

  it('distinguishes an empty trace id from a non-empty one', () => {
    expect(hashGatewayTraceRootSpanId('')).toBe('gwrt3mpitycgwc4c9');
    expect(hashGatewayTraceRootSpanId('')).not.toBe(hashGatewayTraceRootSpanId('trace-001'));
  });
});

describe('createGatewayRequestId fixed-timestamp golden bytes', () => {
  it('emits the exact zero-random byte body under a fixed clock', () => {
    expect(createGatewayRequestId(deterministicOptions(ZERO_RANDOM_SEED))).toBe(
      'gwrq019b76daa80070008000000000000000',
    );
  });

  it('emits the exact mixed-random byte body under a fixed clock', () => {
    expect(createGatewayRequestId(deterministicOptions(MIXED_RANDOM_SEED))).toBe(
      'gwrq019b76daa80074d2ba46e3c05af2841d',
    );
  });
});
