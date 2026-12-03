import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SENSITIVE_CATEGORIES,
  detectorForCategory,
  FALLBACK_PLACEHOLDER_LABEL,
  PII_CATEGORIES,
  PLACEHOLDER_LABELS,
  SECRET_CATEGORIES,
  SENSITIVE_CATEGORIES,
  SENSITIVE_DETECTORS,
  selectSensitiveDetectors,
} from './detectors.js';

describe('sensitive detector registry integrity', () => {
  it('declares one detector per category with no duplicate categories', () => {
    const categories = SENSITIVE_DETECTORS.map((detector) => detector.category);
    expect(new Set(categories).size).toBe(categories.length);
    expect([...categories].sort()).toEqual([...PII_CATEGORIES, ...SECRET_CATEGORIES].sort());
  });

  it('assigns every detector to the kind that lists its category', () => {
    for (const detector of SENSITIVE_DETECTORS) {
      expect(SENSITIVE_CATEGORIES[detector.kind]).toContain(detector.category);
    }
  });

  it('gives every detector a global regex, a closed placeholder label and a mask', () => {
    for (const detector of SENSITIVE_DETECTORS) {
      expect(detector.pattern.global, detector.category).toBe(true);
      expect(detector.placeholderLabel.length).toBeGreaterThan(2);
      expect(detector.mask('sample value')).toContain('*');
    }
  });

  it('keeps placeholder labels unique and includes the fallback', () => {
    expect(PLACEHOLDER_LABELS).toContain(FALLBACK_PLACEHOLDER_LABEL);
    expect(new Set(PLACEHOLDER_LABELS).size).toBe(PLACEHOLDER_LABELS.length);
    for (const detector of SENSITIVE_DETECTORS) {
      expect(PLACEHOLDER_LABELS).toContain(detector.placeholderLabel);
    }
  });

  it('resolves every category through the lookup table', () => {
    for (const category of [...PII_CATEGORIES, ...SECRET_CATEGORIES]) {
      expect(detectorForCategory(category)?.category).toBe(category);
    }
    expect(detectorForCategory('not-a-category')).toBeUndefined();
  });
});

describe('default vs full category sets', () => {
  it('defaults to the high-confidence detectors and keeps url/iban opt-in', () => {
    expect([...DEFAULT_SENSITIVE_CATEGORIES.pii].sort()).toEqual(
      ['credit_card', 'email', 'ipv4', 'phone_number', 'ssn'].sort(),
    );
    expect(DEFAULT_SENSITIVE_CATEGORIES.pii).not.toContain('url');
    expect(DEFAULT_SENSITIVE_CATEGORIES.pii).not.toContain('iban');
    // Every secret detector defaults on: key leakage has no noise trade-off.
    expect(DEFAULT_SENSITIVE_CATEGORIES.secret).toEqual([...SECRET_CATEGORIES]);
  });

  it('selects default detectors when categories is omitted', () => {
    const defaultPii = selectSensitiveDetectors('pii', null).map((d) => d.category);
    expect(defaultPii).not.toContain('url');
    expect(defaultPii).toContain('email');
  });

  it('allows explicitly opting into non-default detectors', () => {
    const selected = selectSensitiveDetectors('pii', new Set(['url', 'iban'])).map(
      (detector) => detector.category,
    );
    expect(selected).toEqual(['url', 'iban']);
  });

  it('returns no detectors for an empty explicit selection', () => {
    expect(selectSensitiveDetectors('pii', new Set())).toEqual([]);
  });

  it('never crosses content kinds', () => {
    expect(
      selectSensitiveDetectors('secret', null).every((detector) => detector.kind === 'secret'),
    ).toBe(true);
    expect(selectSensitiveDetectors('pii', new Set(['jwt']))).toEqual([]);
  });
});
