import { describe, expect, it } from 'vitest';
import { assertKeyedPseudonymKey, createKeyedPseudonymizer } from './pseudonym.js';
import { collectSensitiveMatches } from './matches.js';

const SURROGATE = /^h([a-z0-9]{1,8})\.[A-Za-z0-9_-]{24}$/;

describe('keyed pseudonymizer', () => {
  it('derives a fixed-width versioned surrogate of the same shape for every category', async () => {
    const pseudonymizer = await createKeyedPseudonymizer({ id: 'v1', secret: 'deployment-secret' });
    await pseudonymizer.prime([
      { category: 'email', value: 'ada@example.com' },
      { category: 'credit_card', value: '4242 4242 4242 4242' },
      { category: 'ssn', value: '123-45-6789' },
      { category: 'ipv4', value: '10.0.12.34' },
      { category: 'openai_api_key', value: 'sk-abcdefghijklmnopqrstuvwxyz123456' },
    ]);
    const surrogates = [
      pseudonymizer.replacementFor('email', 'ada@example.com'),
      pseudonymizer.replacementFor('credit_card', '4242 4242 4242 4242'),
      pseudonymizer.replacementFor('ssn', '123-45-6789'),
      pseudonymizer.replacementFor('ipv4', '10.0.12.34'),
      pseudonymizer.replacementFor('openai_api_key', 'sk-abcdefghijklmnopqrstuvwxyz123456'),
    ];
    for (const surrogate of surrogates) {
      expect(surrogate, surrogate ?? 'null').toMatch(SURROGATE);
      expect(surrogate?.startsWith('hv1.')).toBe(true);
      // The raw value never appears in the surrogate.
      expect(surrogate).not.toMatch(/ada|example|4242|6789|sk-/);
    }
    // Surrogates are opaque and category-free, so no detector re-flags them.
    for (const surrogate of surrogates.slice(0, 4)) {
      expect(collectSensitiveMatches(surrogate!, 'pii', undefined)).toEqual([]);
    }
    expect(collectSensitiveMatches(surrogates[4]!, 'secret', undefined)).toEqual([]);
  });

  it('is stable across instances with the same key version and changes with secret or id', async () => {
    const first = await createKeyedPseudonymizer({ id: 'v1', secret: 'deployment-secret' });
    const second = await createKeyedPseudonymizer({ id: 'v1', secret: 'deployment-secret' });
    await first.prime([{ category: 'email', value: 'ada@example.com' }]);
    await second.prime([{ category: 'email', value: 'ada@example.com' }]);
    const a = first.replacementFor('email', 'ada@example.com');
    expect(second.replacementFor('email', 'ada@example.com')).toBe(a);

    const otherSecret = await createKeyedPseudonymizer({ id: 'v1', secret: 'rotated-secret' });
    await otherSecret.prime([{ category: 'email', value: 'ada@example.com' }]);
    expect(otherSecret.replacementFor('email', 'ada@example.com')).not.toBe(a);

    const otherVersion = await createKeyedPseudonymizer({ id: 'v2', secret: 'deployment-secret' });
    await otherVersion.prime([{ category: 'email', value: 'ada@example.com' }]);
    const versioned = otherVersion.replacementFor('email', 'ada@example.com');
    expect(versioned).not.toBe(a);
    expect(versioned?.startsWith('hv2.')).toBe(true);
  });

  it('derives distinct values for distinct inputs and categories', async () => {
    const pseudonymizer = await createKeyedPseudonymizer({ id: 'v1', secret: 'deployment-secret' });
    await pseudonymizer.prime([
      { category: 'email', value: 'ada@example.com' },
      { category: 'email', value: 'grace@example.org' },
      { category: 'ssn', value: 'ada@example.com' },
    ]);
    const values = new Set([
      pseudonymizer.replacementFor('email', 'ada@example.com'),
      pseudonymizer.replacementFor('email', 'grace@example.org'),
      pseudonymizer.replacementFor('ssn', 'ada@example.com'),
    ]);
    expect(values.size).toBe(3);
  });

  it('returns null from the sync lookup before prime', async () => {
    const pseudonymizer = await createKeyedPseudonymizer({ id: 'v1', secret: 'deployment-secret' });
    expect(pseudonymizer.replacementFor('email', 'ada@example.com')).toBeNull();
  });

  it('rejects malformed keys and key ids outside the version charset', () => {
    expect(() => assertKeyedPseudonymKey({ id: 'v1', secret: 'x' })).not.toThrow();
    expect(() => assertKeyedPseudonymKey({ id: '', secret: 'x' })).toThrow(/key id/);
    expect(() => assertKeyedPseudonymKey({ id: 'VERSION9', secret: 'x' })).toThrow(/key id/);
    expect(() => assertKeyedPseudonymKey({ id: 'v1', secret: '' })).toThrow(/non-empty string/);
    expect(() => assertKeyedPseudonymKey({ id: 'v1' })).toThrow(/non-empty string/);
    expect(() => assertKeyedPseudonymKey(null)).toThrow(/id: string/);
  });
});
