import { describe, expect, it } from 'vitest';
import {
  createGatewayTelemetryJobId,
  createGatewayTelemetryWorkerId,
  fingerprintGatewayTelemetryStagedPayload,
} from './queue-ids.js';

/** Fixed 48-bit millisecond timestamp used for deterministic golden vectors. */
const FIXED_NOW_MS = 1767225600000;
const ZERO_RANDOM_SEED = Array.from({ length: 16 }, () => 0);
const MIXED_RANDOM_SEED = [
  0xa5, 0x7c, 0x1f, 0xe3, 0x09, 0x6b, 0x4d, 0x2e, 0x91, 0xb8, 0x37, 0xc0, 0x5a, 0xf2, 0x84, 0x1d,
];

function deterministicOptions(seed: number[]) {
  return { msecs: FIXED_NOW_MS, random: Uint8Array.from(seed) };
}

describe('createGatewayTelemetryJobId', () => {
  it('emits the gwtj prefix followed by a 32-character v7 hex body', () => {
    const id = createGatewayTelemetryJobId();
    expect(id.startsWith('gwtj')).toBe(true);
    expect(id.slice(4)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('carries the v7 version and variant markers and never repeats', () => {
    const seen = new Set<string>();
    for (let index = 0; index < 200; index += 1) {
      const id = createGatewayTelemetryJobId();
      const hex = id.slice(4);
      expect(hex[12]).toBe('7');
      expect(Number.parseInt(hex.slice(16, 18), 16) & 0xc0).toBe(0x80);
      seen.add(id);
    }
    expect(seen.size).toBe(200);
  });
});

describe('createGatewayTelemetryWorkerId', () => {
  it('emits the gwtw prefix followed by a 32-character hex body', () => {
    const id = createGatewayTelemetryWorkerId();
    expect(id.startsWith('gwtw')).toBe(true);
    expect(id.slice(4)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('carries the v7 version and variant markers and never repeats', () => {
    const seen = new Set<string>();
    for (let index = 0; index < 200; index += 1) {
      const id = createGatewayTelemetryWorkerId();
      const hex = id.slice(4);
      expect(hex[12]).toBe('7');
      expect(Number.parseInt(hex.slice(16, 18), 16) & 0xc0).toBe(0x80);
      seen.add(id);
    }
    expect(seen.size).toBe(200);
  });
});

describe('fingerprintGatewayTelemetryStagedPayload fixed fingerprint vectors', () => {
  it('reproduces the dual FNV initial values for an empty payload', () => {
    expect(fingerprintGatewayTelemetryStagedPayload('')).toBe('811c9dc501000193');
  });

  it('reproduces the digest for ASCII text character by character', () => {
    expect(fingerprintGatewayTelemetryStagedPayload('provon')).toBe('ef632ea3b705be59');
    expect(fingerprintGatewayTelemetryStagedPayload('Provon')).toBe('df38d4c3039a6879');
  });

  it('yields the same digest for a string and a binary blob over the same text', () => {
    const bytes = new TextEncoder().encode('blob payload');
    expect(fingerprintGatewayTelemetryStagedPayload('blob payload')).toBe('5b964514e1a34946');
    expect(fingerprintGatewayTelemetryStagedPayload(bytes)).toBe('5b964514e1a34946');
  });

  it('matches between incremental feeding in chunks and one-shot feeding', () => {
    expect(fingerprintGatewayTelemetryStagedPayload('stable content')).toBe('9f9d7ffb2fbb784b');
    expect(
      fingerprintGatewayTelemetryStagedPayload(new TextEncoder().encode('stable content')),
    ).toBe('9f9d7ffb2fbb784b');
  });

  it('reproduces the digest for a UTF-8 multi-byte payload', () => {
    expect(fingerprintGatewayTelemetryStagedPayload('测试😀 payload')).toBe('b99ebea0bfddc174');
  });

  it('reproduces fixed digests for kana, Hangul, Arabic and accented-Latin payloads', () => {
    expect(fingerprintGatewayTelemetryStagedPayload('テスト ペイロード 🚀')).toBe(
      '242203110a5b705f',
    );
    expect(fingerprintGatewayTelemetryStagedPayload('테스트 페이로드')).toBe('9cb5ce166f6aa8fa');
    expect(fingerprintGatewayTelemetryStagedPayload('حمولة الاختبار')).toBe('45f3a9ce6041fa08');
    expect(fingerprintGatewayTelemetryStagedPayload('cafétéria naïve señor')).toBe(
      '908c2a6eca35b1d0',
    );
  });

  it('yields the same digest for a multilingual string and its UTF-8 bytes', () => {
    const text = 'محمولة-日本語-한국어-cafétéria';
    expect(fingerprintGatewayTelemetryStagedPayload(text)).toBe(
      fingerprintGatewayTelemetryStagedPayload(new TextEncoder().encode(text)),
    );
  });
});

describe('telemetry generated ids fixed-timestamp golden bytes', () => {
  it.each([
    ['createGatewayTelemetryJobId', createGatewayTelemetryJobId, 'gwtj'],
    ['createGatewayTelemetryWorkerId', createGatewayTelemetryWorkerId, 'gwtw'],
  ])('%s emits the exact zero-random byte body under a fixed clock', (_name, factory, prefix) => {
    expect(factory(deterministicOptions(ZERO_RANDOM_SEED))).toBe(
      `${prefix}019b76daa80070008000000000000000`,
    );
  });

  it('createGatewayTelemetryJobId emits the exact mixed-random byte body under a fixed clock', () => {
    expect(createGatewayTelemetryJobId(deterministicOptions(MIXED_RANDOM_SEED))).toBe(
      'gwtj019b76daa80074d2ba46e3c05af2841d',
    );
  });
});
