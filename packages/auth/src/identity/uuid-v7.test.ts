import { describe, expect, it } from 'vitest';
import { createPrefixedAuthId } from './uuid-v7.js';

/** Fixed test timestamp: 2023-11-14T22:13:20Z. */
const FIXED_NOW_MS = 1700000000000;

/** Fixed options with all-zero random bytes. */
function zeroOptions() {
  return { msecs: FIXED_NOW_MS, random: new Uint8Array(16) };
}

/** At a fixed time with zero random bits, the body is fixed by the timestamp and version/variant markers. */
const ZERO_RANDOM_BODY = '018bcfe5680070008000000000000000';

/** Body = the 32 hex characters remaining after the four-letter prefix. */
function body(id: string): string {
  return id.slice(4);
}

describe('Auth UUIDv7 primitive golden vectors (fixed time + fixed random bytes)', () => {
  it('joins a fixed prefix to a deterministic body', () => {
    expect(createPrefixedAuthId('auus', zeroOptions())).toBe(`auus${ZERO_RANDOM_BODY}`);
  });

  it('feeds random bytes into the matching body positions while version/variant markers stay set', () => {
    const random = new Uint8Array(16);
    for (let index = 0; index < 16; index += 1) random[index] = (index * 17 + 3) & 0xff;
    expect(createPrefixedAuthId('auus', { msecs: FIXED_NOW_MS, random })).toBe(
      'auus018bcfe568007697aa2e71becfe0f102',
    );
  });
});

describe('UUIDv7 body structure', () => {
  it('outputs a fixed prefix plus 32 lowercase hex characters', () => {
    expect(createPrefixedAuthId('auak')).toMatch(/^auak[0-9a-f]{32}$/);
    expect(createPrefixedAuthId('auet')).toMatch(/^auet[0-9a-f]{32}$/);
  });

  it('carries the RFC 9562 version 7 and variant markers', () => {
    for (let index = 0; index < 200; index += 1) {
      const hex = body(createPrefixedAuthId('auus'));
      expect(hex[12]).toBe('7');
      expect(Number.parseInt(hex.slice(16, 18), 16) & 0xc0).toBe(0x80);
    }
  });

  it('encodes the current time in the leading 48 bits', () => {
    const before = Date.now();
    const hex = body(createPrefixedAuthId('auus'));
    const after = Date.now();
    const timeMs = Number.parseInt(hex.slice(0, 12), 16);
    expect(timeMs).toBeGreaterThanOrEqual(before);
    expect(timeMs).toBeLessThanOrEqual(after);
  });

  it('never repeats ids minted in the same millisecond', () => {
    const ids = new Set<string>();
    for (let index = 0; index < 50000; index += 1) ids.add(createPrefixedAuthId('auus'));
    expect(ids.size).toBe(50000);
  });

  it('varies the random bits across calls while the timestamp stays fixed', () => {
    const bodies = new Set<string>();
    for (let index = 0; index < 500; index += 1) {
      bodies.add(body(createPrefixedAuthId('auus')).slice(13));
    }
    expect(bodies.size).toBe(500);
  });
});
