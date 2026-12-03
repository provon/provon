import { describe, expect, it } from 'vitest';
import { createProjectDashboardId } from './identity.js';

/** Return the 32-hex body after stripping the four-letter prefix. */
function body(id: string): string {
  return id.slice(4);
}

describe('createProjectDashboardId', () => {
  it('emits the obdb prefix followed by a 32-hex body', () => {
    const id = createProjectDashboardId();
    expect(id.startsWith('obdb')).toBe(true);
    expect(body(id)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('carries RFC 9562 version 7 and variant markers', () => {
    for (let index = 0; index < 200; index += 1) {
      const hex = body(createProjectDashboardId());
      expect(hex[12]).toBe('7');
      expect(Number.parseInt(hex.slice(16, 18), 16) & 0xc0).toBe(0x80);
    }
  });

  it('encodes the current time in the leading 48 bits', () => {
    const before = Date.now();
    const hex = body(createProjectDashboardId());
    const after = Date.now();
    const timeMs = Number.parseInt(hex.slice(0, 12), 16);
    expect(timeMs).toBeGreaterThanOrEqual(before);
    expect(timeMs).toBeLessThanOrEqual(after);
  });

  it('does not repeat within the same millisecond', () => {
    const ids = new Set<string>();
    for (let index = 0; index < 50000; index += 1) ids.add(createProjectDashboardId());
    expect(ids.size).toBe(50000);
  });

  it('random tail varies while the timestamp window is unchanged', () => {
    const bodies = new Set<string>();
    for (let index = 0; index < 500; index += 1) {
      bodies.add(body(createProjectDashboardId()).slice(13));
    }
    expect(bodies.size).toBe(500);
  });
});

describe('createProjectDashboardId fixed-time golden vectors', () => {
  const FIXED_TIMESTAMP_MS = 1700000000000;
  const ZERO_RANDOM_BODY = '018bcfe5680070008000000000000000';
  const MIXED_RANDOM_BODY = '018bcfe568007099aaaef1deef001122';
  const MIXED_RANDOM = Uint8Array.from([
    0x23, 0x34, 0x45, 0x56, 0x67, 0x78, 0x89, 0x9a, 0xab, 0xbc, 0xcd, 0xde, 0xef, 0x00, 0x11, 0x22,
  ]);

  it('all-zero random bytes at the fixed timestamp yield the full fixed golden id', () => {
    expect(
      createProjectDashboardId({ msecs: FIXED_TIMESTAMP_MS, random: new Uint8Array(16) }),
    ).toBe(`obdb${ZERO_RANDOM_BODY}`);
  });

  it('mixed random bytes keep the RFC 9562 version/variant masks in the full output', () => {
    expect(createProjectDashboardId({ msecs: FIXED_TIMESTAMP_MS, random: MIXED_RANDOM })).toBe(
      `obdb${MIXED_RANDOM_BODY}`,
    );
  });
});
