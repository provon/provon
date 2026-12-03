import { describe, expect, it } from 'vitest';
import { createIngestJobId, createIngestQueueWorkerId } from './identity.js';

/** Return the 32-hex body after stripping the four-letter prefix. */
function body(id: string): string {
  return id.slice(4);
}

describe('Ingest job identity createIngestJobId', () => {
  it('emits the obij prefix followed by a 32-hex body', () => {
    const id = createIngestJobId();
    expect(id.startsWith('obij')).toBe(true);
    expect(body(id)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('carries RFC 9562 version 7 and variant markers', () => {
    for (let index = 0; index < 200; index += 1) {
      const hex = body(createIngestJobId());
      expect(hex[12]).toBe('7');
      expect(Number.parseInt(hex.slice(16, 18), 16) & 0xc0).toBe(0x80);
    }
  });

  it('encodes the current time in the leading 48 bits; the random tail varies', () => {
    const before = Date.now();
    const hex = body(createIngestJobId());
    const after = Date.now();
    const timeMs = Number.parseInt(hex.slice(0, 12), 16);
    expect(timeMs).toBeGreaterThanOrEqual(before);
    expect(timeMs).toBeLessThanOrEqual(after);

    const tails = new Set<string>();
    for (let index = 0; index < 500; index += 1) tails.add(body(createIngestJobId()).slice(13));
    expect(tails.size).toBe(500);
  });

  it('does not repeat within the same millisecond', () => {
    const ids = new Set<string>();
    for (let index = 0; index < 50000; index += 1) ids.add(createIngestJobId());
    expect(ids.size).toBe(50000);
  });
});

describe('Queue consumer identity createIngestQueueWorkerId', () => {
  it('emits the obwk prefix followed by a 32-hex body', () => {
    const id = createIngestQueueWorkerId();
    expect(id.startsWith('obwk')).toBe(true);
    expect(body(id)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('carries RFC 9562 version 7 and variant markers', () => {
    for (let index = 0; index < 200; index += 1) {
      const hex = body(createIngestQueueWorkerId());
      expect(hex[12]).toBe('7');
      expect(Number.parseInt(hex.slice(16, 18), 16) & 0xc0).toBe(0x80);
    }
  });

  it('encodes the current time in the leading 48 bits; the random tail varies', () => {
    const before = Date.now();
    const hex = body(createIngestQueueWorkerId());
    const after = Date.now();
    const timeMs = Number.parseInt(hex.slice(0, 12), 16);
    expect(timeMs).toBeGreaterThanOrEqual(before);
    expect(timeMs).toBeLessThanOrEqual(after);

    const tails = new Set<string>();
    for (let index = 0; index < 500; index += 1)
      tails.add(body(createIngestQueueWorkerId()).slice(13));
    expect(tails.size).toBe(500);
  });

  it('never collides with the job id prefix', () => {
    expect(createIngestQueueWorkerId()).not.toMatch(/^obij/);
    expect(createIngestJobId()).not.toMatch(/^obwk/);
  });
});

describe('Ingest identities fixed-time golden vectors', () => {
  const FIXED_TIMESTAMP_MS = 1700000000000;
  const ZERO_RANDOM_BODY = '018bcfe5680070008000000000000000';
  const MIXED_RANDOM_BODY = '018bcfe568007099aaaef1deef001122';
  const MIXED_RANDOM = Uint8Array.from([
    0x23, 0x34, 0x45, 0x56, 0x67, 0x78, 0x89, 0x9a, 0xab, 0xbc, 0xcd, 0xde, 0xef, 0x00, 0x11, 0x22,
  ]);

  it('all-zero random bytes at the fixed timestamp yield full fixed golden job and worker ids', () => {
    const options = { msecs: FIXED_TIMESTAMP_MS, random: new Uint8Array(16) };
    expect(createIngestJobId(options)).toBe(`obij${ZERO_RANDOM_BODY}`);
    expect(createIngestQueueWorkerId(options)).toBe(`obwk${ZERO_RANDOM_BODY}`);
  });

  it('mixed random bytes keep RFC 9562 masks; only the prefix differs per factory', () => {
    const options = { msecs: FIXED_TIMESTAMP_MS, random: MIXED_RANDOM };
    expect(createIngestJobId(options)).toBe(`obij${MIXED_RANDOM_BODY}`);
    expect(createIngestQueueWorkerId(options)).toBe(`obwk${MIXED_RANDOM_BODY}`);
  });
});
