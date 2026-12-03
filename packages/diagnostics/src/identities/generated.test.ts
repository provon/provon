import { describe, expect, it } from 'vitest';
import { createDiagnosticsId } from './generated.js';

/** Fixed test timestamp: 2025-01-01T00:00:00Z. */
const FIXED_NOW_MS = 1735689600000;
/** Fixed test random vector (16 bytes); the production path never uses it. */
const FIXED_RANDOM = [
  0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
];

/** Build deterministic uuid v7 options from the fixed timestamp and random vector. */
function fixedOptions() {
  return { msecs: FIXED_NOW_MS, random: Uint8Array.from(FIXED_RANDOM) };
}

describe('generated id fixed vectors', () => {
  it('reproduces the three work-item prefixes byte-for-byte with injected options', () => {
    expect(createDiagnosticsId('dgho', fixedOptions())).toBe(
      'dgho01941f297c0074debc048d6789abcdef',
    );
    expect(createDiagnosticsId('dgwi', fixedOptions())).toBe(
      'dgwi01941f297c0074debc048d6789abcdef',
    );
    expect(createDiagnosticsId('dgct', fixedOptions())).toBe(
      'dgct01941f297c0074debc048d6789abcdef',
    );
  });

  it('the leading 12 hex chars are the millisecond timestamp, with v7 version and variant markers', () => {
    const body = createDiagnosticsId('dgwi', fixedOptions()).slice(4);
    expect(body.slice(0, 12)).toBe(FIXED_NOW_MS.toString(16).padStart(12, '0'));
    expect(body[12]).toBe('7');
    expect('89ab').toContain(body[16]!);
  });
});

describe('default runtime path (layout shared by Node and Workers)', () => {
  it('emits "prefix + 32 hyphen-free hex chars" carrying UUIDv7 markers', () => {
    for (const prefix of ['dgho', 'dgwi', 'dgct']) {
      for (let index = 0; index < 20; index += 1) {
        const id = createDiagnosticsId(prefix);
        expect(id).toMatch(new RegExp(`^${prefix}[0-9a-f]{32}$`));
        const body = id.slice(4);
        expect(body[12]).toBe('7');
        expect('89ab').toContain(body[16]!);
      }
    }
  });

  it('produces distinct values on every call through the default path', () => {
    const values = new Set(
      Array.from({ length: 200 }, (_, index) =>
        createDiagnosticsId(index % 3 === 0 ? 'dgho' : index % 3 === 1 ? 'dgwi' : 'dgct'),
      ),
    );
    expect(values.size).toBe(200);
  });
});
