import { describe, expect, it } from 'vitest';
import {
  createGatewayUsagePolicyId,
  createGatewayUsageReservationId,
  hashGatewayUsageEventId,
} from './usage-ids.js';

/** Fixed 48-bit millisecond timestamp used for deterministic golden vectors. */
const FIXED_NOW_MS = 1767225600000;
const ZERO_RANDOM_SEED = Array.from({ length: 16 }, () => 0);
const MIXED_RANDOM_SEED = [
  0xa5, 0x7c, 0x1f, 0xe3, 0x09, 0x6b, 0x4d, 0x2e, 0x91, 0xb8, 0x37, 0xc0, 0x5a, 0xf2, 0x84, 0x1d,
];

function deterministicOptions(seed: number[]) {
  return { msecs: FIXED_NOW_MS, random: Uint8Array.from(seed) };
}

describe('usage record generated ids', () => {
  it.each([
    ['createGatewayUsagePolicyId', createGatewayUsagePolicyId, 'gwpl'],
    ['createGatewayUsageReservationId', createGatewayUsageReservationId, 'gwrs'],
  ])('%s uses a fixed prefix followed by a 32-character hex body', (_name, factory, prefix) => {
    const id = factory();
    expect(id.startsWith(prefix)).toBe(true);
    expect(id.slice(4)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('carries the v7 version and variant markers and never repeats', () => {
    for (const factory of [createGatewayUsagePolicyId, createGatewayUsageReservationId]) {
      const seen = new Set<string>();
      for (let index = 0; index < 200; index += 1) {
        const id = factory();
        const hex = id.slice(4);
        expect(hex[12]).toBe('7');
        expect(Number.parseInt(hex.slice(16, 18), 16) & 0xc0).toBe(0x80);
        seen.add(id);
      }
      expect(seen.size).toBe(200);
    }
  });
});

describe('hashGatewayUsageEventId fixed derived vectors', () => {
  it('reproduces the fixed value for a violation event', () => {
    expect(hashGatewayUsageEventId('violation', 'req-1', 'pol-1')).toBe('gwue3fbqnsycl86n5');
  });

  it('reproduces the fixed value for a threshold event', () => {
    expect(hashGatewayUsageEventId('threshold', 'req-1', 'pol-1', 'tokens')).toBe(
      'gwue02qvi86scfjkz',
    );
  });

  it('reproduces the fixed value when a middle part is an empty string', () => {
    expect(hashGatewayUsageEventId('violation', '', 'pol-1')).toBe('gwue0wjfhorq38nf1');
  });

  it('reproduces the fixed value with no locator parts', () => {
    expect(hashGatewayUsageEventId('violation')).toBe('gwue0r1wlsxpxw4qq');
  });

  it('reproduces the fixed value for multi-byte locator parts', () => {
    expect(hashGatewayUsageEventId('violation', 'req-测试😀', 'pol-1')).toBe('gwue13hat9y1n7m4v');
  });

  it('reproduces fixed values for kana, Hangul, Arabic and accented-Latin locators', () => {
    expect(hashGatewayUsageEventId('violation', 'req-日本語', 'pol-1')).toBe('gwue29ttsr5m4b5lb');
    expect(hashGatewayUsageEventId('violation', 'req-セッション', 'pol-1')).toBe(
      'gwue3co6th89s4iif',
    );
    expect(hashGatewayUsageEventId('violation', 'req-대화', 'pol-1')).toBe('gwue16vbeo9berfna');
    expect(hashGatewayUsageEventId('violation', 'req-مرجع', 'pol-1')).toBe('gwue0191ezc76lx4z');
    expect(hashGatewayUsageEventId('violation', 'req-cafétéria', 'pol-1')).toBe(
      'gwue124tf62shjry0',
    );
  });

  it('is deterministic and renders a fixed-width 13-character digest', () => {
    const args = ['violation', 'req-1', 'pol-1'] as const;
    expect(hashGatewayUsageEventId(...args)).toBe(hashGatewayUsageEventId(...args));
    expect(hashGatewayUsageEventId(...args).slice(4)).toHaveLength(13);
  });
});

describe('hashGatewayUsageEventId derived-boundary invariants', () => {
  it('separates part grouping: concatenated text cannot impersonate two parts', () => {
    expect(hashGatewayUsageEventId('violation', 'ab', 'c')).not.toBe(
      hashGatewayUsageEventId('violation', 'abc'),
    );
    expect(hashGatewayUsageEventId('violation', 'a', 'b')).not.toBe(
      hashGatewayUsageEventId('violation', 'ab'),
    );
  });

  it('distinguishes an empty part from a missing part', () => {
    expect(hashGatewayUsageEventId('violation', 'a', '')).not.toBe(
      hashGatewayUsageEventId('violation', 'a'),
    );
    expect(hashGatewayUsageEventId('violation', '')).not.toBe(hashGatewayUsageEventId('violation'));
  });

  it('JSON encoding keeps part boundaries unforgeable across different groupings', () => {
    expect(hashGatewayUsageEventId('violation', 'a\xff', 'b')).not.toBe(
      hashGatewayUsageEventId('violation', 'a', '\xffb'),
    );
  });

  it('input order defines the idempotent scope: swapping locator parts yields a different id', () => {
    expect(hashGatewayUsageEventId('violation', 'req-1', 'pol-1')).not.toBe(
      hashGatewayUsageEventId('violation', 'pol-1', 'req-1'),
    );
  });

  it('is semantically sensitive: reversed strings and distinct astral codepoints stay distinct', () => {
    expect(hashGatewayUsageEventId('violation', '测试')).not.toBe(
      hashGatewayUsageEventId('violation', '试测'),
    );
    expect(hashGatewayUsageEventId('violation', '😀')).not.toBe(
      hashGatewayUsageEventId('violation', '🙂'),
    );
  });

  it('keeps reversed Hangul locators distinct as fixed vectors', () => {
    expect(hashGatewayUsageEventId('violation', '안녕')).toBe('gwue3oaikrjrbi9dv');
    expect(hashGatewayUsageEventId('violation', '녕안')).toBe('gwue2mcyfoqft93vd');
    expect(hashGatewayUsageEventId('violation', '안녕')).not.toBe(
      hashGatewayUsageEventId('violation', '녕안'),
    );
  });
});

describe('usage generated ids fixed-timestamp golden bytes', () => {
  it.each([
    ['createGatewayUsagePolicyId', createGatewayUsagePolicyId, 'gwpl'],
    ['createGatewayUsageReservationId', createGatewayUsageReservationId, 'gwrs'],
  ])('%s emits the exact zero-random byte body under a fixed clock', (_name, factory, prefix) => {
    expect(factory(deterministicOptions(ZERO_RANDOM_SEED))).toBe(
      `${prefix}019b76daa80070008000000000000000`,
    );
  });

  it('createGatewayUsageReservationId emits the exact mixed-random byte body under a fixed clock', () => {
    expect(createGatewayUsageReservationId(deterministicOptions(MIXED_RANDOM_SEED))).toBe(
      'gwrs019b76daa80074d2ba46e3c05af2841d',
    );
  });
});
