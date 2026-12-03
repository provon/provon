import { describe, expect, it } from 'vitest';
import {
  createPricingTierId,
  createPricingTierPriceId,
  createProjectCustomModelPriceId,
  createProjectModelPriceOverrideId,
} from './model-price-ids.js';

/** Fixed test timestamp: 2025-01-01T00:00:00Z. */
const FIXED_NOW_MS = 1735689600000;

/** Fixed test random vector (16 bytes); never used on the production path. */
const FIXED_RANDOM = [
  0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
];

/** Deterministic body for fixed time + fixed random vector. */
const FIXED_BODY = '01941f297c0074debc048d6789abcdef';

/** Build fixed uuid options. */
function fixedOptions() {
  return { msecs: FIXED_NOW_MS, random: Uint8Array.from(FIXED_RANDOM) };
}

describe('Model-pricing identity IDs: fixed vector', () => {
  it('mpmd project custom price reproduces byte-for-byte', () => {
    expect(createProjectCustomModelPriceId(fixedOptions())).toBe(`mpmd${FIXED_BODY}`);
  });

  it('mpov project override reproduces byte-for-byte', () => {
    expect(createProjectModelPriceOverrideId(fixedOptions())).toBe(`mpov${FIXED_BODY}`);
  });

  it('mptr pricing tier reproduces byte-for-byte', () => {
    expect(createPricingTierId(fixedOptions())).toBe(`mptr${FIXED_BODY}`);
  });

  it('mppr tier price row reproduces byte-for-byte', () => {
    expect(createPricingTierPriceId(fixedOptions())).toBe(`mppr${FIXED_BODY}`);
  });

  it('first 12 hex chars encode the millisecond timestamp', () => {
    const id = createProjectModelPriceOverrideId(fixedOptions());
    expect(id.slice(4, 16)).toBe(FIXED_NOW_MS.toString(16).padStart(12, '0'));
  });
});

describe('Default runtime path (UUIDv7 layout shared by Node and Workers)', () => {
  const factories = [
    ['createProjectCustomModelPriceId', createProjectCustomModelPriceId, 'mpmd'],
    ['createProjectModelPriceOverrideId', createProjectModelPriceOverrideId, 'mpov'],
    ['createPricingTierId', createPricingTierId, 'mptr'],
    ['createPricingTierPriceId', createPricingTierPriceId, 'mppr'],
  ] as const;

  it.each(factories)(
    '%s emits "fixed prefix + 32 lowercase hex chars"',
    (_name, factory, prefix) => {
      const id = factory();
      expect(id.startsWith(prefix)).toBe(true);
      expect(id.slice(4)).toMatch(/^[0-9a-f]{32}$/);
    },
  );

  it('every sample carries RFC 9562 version 7 and variant 10xx bits', () => {
    for (const [, factory] of factories) {
      for (let index = 0; index < 50; index += 1) {
        const body = factory().slice(4);
        expect(body[12]).toBe('7');
        expect(Number.parseInt(body.slice(16, 18), 16) & 0xc0).toBe(0x80);
      }
    }
  });

  it('all four factories mint unique IDs across a high-volume burst', () => {
    for (const [, factory] of factories) {
      const ids = new Set<string>();
      for (let index = 0; index < 5000; index += 1) ids.add(factory());
      expect(ids.size).toBe(5000);
    }
  });

  it('top 48 bits encode a millisecond timestamp near mint time', () => {
    const before = Date.now();
    const body = createProjectCustomModelPriceId().slice(4);
    const after = Date.now();
    const timeMs = Number.parseInt(body.slice(0, 12), 16);
    expect(timeMs).toBeGreaterThanOrEqual(before);
    expect(timeMs).toBeLessThanOrEqual(after);
  });

  it('the four prefixes are distinct from each other', () => {
    const prefixes = factories.map(([, , prefix]) => prefix);
    expect(new Set(prefixes).size).toBe(4);
  });
});
