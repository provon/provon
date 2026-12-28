import { describe, expect, it } from 'vitest';
import { createQuestionAnswerId, createQuestionId } from './question-ids.js';

/** Fixed test timestamp: 2025-01-01T00:00:00Z. */
const FIXED_NOW_MS = 1735689600000;

/** Fixed test random vector (16 bytes); never used on the production path. */
const FIXED_RANDOM = [
  0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
];

const FIXED_BODY = '01941f297c0074debc048d6789abcdef';

function fixedOptions() {
  return { msecs: FIXED_NOW_MS, random: Uint8Array.from(FIXED_RANDOM) };
}

describe('Questions identity IDs: fixed vector', () => {
  it('qnqu question reproduces byte-for-byte', () => {
    expect(createQuestionId(fixedOptions())).toBe(`qnqu${FIXED_BODY}`);
  });

  it('qnas answer history reproduces byte-for-byte', () => {
    expect(createQuestionAnswerId(fixedOptions())).toBe(`qnas${FIXED_BODY}`);
  });
});
