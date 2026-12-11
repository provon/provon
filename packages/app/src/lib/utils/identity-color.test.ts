import { describe, expect, it } from 'vitest';
import { identityColorIndex, identityTileClass } from './identity-color';

describe('identityColorIndex', () => {
  it('is stable for the same seed', () => {
    expect(identityColorIndex('org_abc')).toBe(identityColorIndex('org_abc'));
  });

  it('returns an index inside the palette range', () => {
    for (const seed of ['', 'a', 'yy c workspace', 'proj_123', '中文名称']) {
      const index = identityColorIndex(seed);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(8);
    }
  });

  it('spreads a set of distinct seeds across more than one color', () => {
    const indices = new Set(
      Array.from({ length: 64 }, (_, index) => identityColorIndex(`project_${index}`)),
    );
    expect(indices.size).toBeGreaterThan(1);
  });
});

describe('identityTileClass', () => {
  it('maps the index to the matching literal background and foreground classes', () => {
    const seed = 'stable-seed';
    const index = identityColorIndex(seed);
    expect(identityTileClass(seed)).toBe(`bg-identity-${index + 1} text-identity-foreground!`);
  });

  it('returns a complete class pair for an empty seed', () => {
    expect(identityTileClass('')).toMatch(/^bg-identity-[1-8] text-identity-foreground!$/);
  });
});
