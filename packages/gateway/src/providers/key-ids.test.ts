import { describe, expect, it } from 'vitest';
import {
  createGatewayModelBindingId,
  createGatewayProviderCredentialId,
  createGatewayProviderKeyId,
  hashGatewayCredentialFingerprint,
} from './key-ids.js';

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

describe('provider record generated ids', () => {
  it.each([
    ['createGatewayProviderKeyId', createGatewayProviderKeyId, 'gwky'],
    ['createGatewayProviderCredentialId', createGatewayProviderCredentialId, 'gwcr'],
    ['createGatewayModelBindingId', createGatewayModelBindingId, 'gwmb'],
  ])('%s uses a fixed prefix followed by a 32-character hex body', (_name, factory, prefix) => {
    const id = factory();
    expect(id.startsWith(prefix)).toBe(true);
    expect(id.slice(4)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('carries the v7 version and variant markers and never repeats', () => {
    const factories = [
      createGatewayProviderKeyId,
      createGatewayProviderCredentialId,
      createGatewayModelBindingId,
    ];
    for (const factory of factories) {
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

describe('hashGatewayCredentialFingerprint', () => {
  it('reproduces the fixed vector for a known credential id', () => {
    expect(hashGatewayCredentialFingerprint('cred-01HZ9ABC')).toBe('gwcr3fkndbt7m7q3y');
  });

  it('keeps the fixed vector stable for a multi-byte credential id', () => {
    expect(hashGatewayCredentialFingerprint('cred-测试😀')).toBe('gwcr21lkhvhongpsr');
  });

  it('reproduces fixed vectors for kana, Hangul, Arabic and accented-Latin ids', () => {
    expect(hashGatewayCredentialFingerprint('cred-ネットワーク')).toBe('gwcr2rbijjccittka');
    expect(hashGatewayCredentialFingerprint('cred-자격증')).toBe('gwcr1mb5bskd9amn6');
    expect(hashGatewayCredentialFingerprint('cred-بيانات-اعتماد')).toBe('gwcr26ojfud77wxqi');
    expect(hashGatewayCredentialFingerprint('cred-café-ñandú')).toBe('gwcr3jmmicijvg1fw');
  });

  it('distinguishes an empty credential id from a non-empty one', () => {
    expect(hashGatewayCredentialFingerprint('')).toBe('gwcr3mpitycgwc4c9');
    expect(hashGatewayCredentialFingerprint('')).not.toBe(
      hashGatewayCredentialFingerprint('cred-01HZ9ABC'),
    );
  });

  it('is deterministic, fixed-width, and separates different ids', () => {
    const id = 'cred-01HZ9ABC';
    expect(hashGatewayCredentialFingerprint(id)).toBe(hashGatewayCredentialFingerprint(id));
    expect(hashGatewayCredentialFingerprint(id).slice(4)).toHaveLength(13);
    expect(hashGatewayCredentialFingerprint('cred-A')).not.toBe(
      hashGatewayCredentialFingerprint('cred-B'),
    );
  });

  it('is semantically sensitive: reversed strings and distinct astral codepoints stay distinct', () => {
    expect(hashGatewayCredentialFingerprint('测试')).not.toBe(
      hashGatewayCredentialFingerprint('试测'),
    );
    expect(hashGatewayCredentialFingerprint('😀')).not.toBe(hashGatewayCredentialFingerprint('🙂'));
  });

  it('keeps reversed Hangul strings distinct as fixed vectors', () => {
    expect(hashGatewayCredentialFingerprint('안녕')).toBe('gwcr344s2gstd8exq');
    expect(hashGatewayCredentialFingerprint('녕안')).toBe('gwcr3jhqf1w3oz9kg');
    expect(hashGatewayCredentialFingerprint('안녕')).not.toBe(
      hashGatewayCredentialFingerprint('녕안'),
    );
  });
});

describe('provider generated ids fixed-timestamp golden bytes', () => {
  it.each([
    ['createGatewayProviderKeyId', createGatewayProviderKeyId, 'gwky'],
    ['createGatewayProviderCredentialId', createGatewayProviderCredentialId, 'gwcr'],
    ['createGatewayModelBindingId', createGatewayModelBindingId, 'gwmb'],
  ])('%s emits the exact zero-random byte body under a fixed clock', (_name, factory, prefix) => {
    expect(factory(deterministicOptions(ZERO_RANDOM_SEED))).toBe(
      `${prefix}019b76daa80070008000000000000000`,
    );
  });

  it('createGatewayProviderKeyId emits the exact mixed-random byte body under a fixed clock', () => {
    expect(createGatewayProviderKeyId(deterministicOptions(MIXED_RANDOM_SEED))).toBe(
      'gwky019b76daa80074d2ba46e3c05af2841d',
    );
  });
});
