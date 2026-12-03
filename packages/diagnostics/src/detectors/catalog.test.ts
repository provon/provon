import { describe, expect, it } from 'vitest';

import { builtinDiagnostic, builtinDiagnosticCatalog } from './catalog.js';
import { BUILTIN_FINDING_TYPE_SET } from '../taxonomy/catalog.js';
import {
  FINDING_ATTRIBUTIONS,
  FINDING_STAGES,
  FINDING_TYPES,
  isFindingType,
} from '../taxonomy/finding-types.js';

/**
 * Types with no deterministic detector family: they stay review-discoverable-only
 * (the model may propose them under whole_trajectory, but no mechanical detector
 * ever closes them).
 */
const REVIEW_DISCOVERABLE_ONLY = new Set([
  'retrieval-insufficient',
  'input-underspecified',
  'goal-misunderstood',
  'capability-unavailable',
] as const);

describe('builtin diagnostic catalog', () => {
  it('exposes exactly the 14 unified types in FINDING_TYPES order', () => {
    const types = builtinDiagnosticCatalog.list().map((d) => d.type);
    expect(types).toEqual([...FINDING_TYPES]);
    expect(types).toHaveLength(14);
  });

  it('carries the static taxonomy contract for every type', () => {
    for (const definition of builtinDiagnosticCatalog.list()) {
      expect(isFindingType(definition.type)).toBe(true);
      expect(FINDING_STAGES).toContain(definition.stage);
      expect(FINDING_ATTRIBUTIONS).toContain(definition.attribution);
      expect(['root', 'symptom']).toContain(definition.causalRole);
      expect(definition.review.reviewQuestion).not.toBe('');
      expect(definition.review.confirmationCriteria).not.toBe('');
    }
  });

  it('covers every type with a contract; review-only types stay review-discoverable', () => {
    for (const type of FINDING_TYPES) {
      expect(BUILTIN_FINDING_TYPE_SET.has(type)).toBe(true);
      const definition = builtinDiagnostic(type);
      const expectRuleSignal = !REVIEW_DISCOVERABLE_ONLY.has(type);
      expect(definition.ruleSignal).toBe(expectRuleSignal);
    }
  });

  it('separates rule-signal types from review-discoverable types', () => {
    const ruleTypes = builtinDiagnosticCatalog.ruleSignalTypes();
    const discoverable = builtinDiagnosticCatalog.reviewDiscoverableTypes();
    expect(new Set(ruleTypes)).toEqual(
      new Set(FINDING_TYPES.filter((t) => !REVIEW_DISCOVERABLE_ONLY.has(t))),
    );
    expect(discoverable).toEqual(FINDING_TYPES.filter((t) => REVIEW_DISCOVERABLE_ONLY.has(t)));
  });

  it('provides immutable lookup semantics', () => {
    expect(builtinDiagnosticCatalog.has('runtime-interruption')).toBe(true);
    expect(builtinDiagnostic('runtime-interruption').label).toBeTruthy();
    expect(builtinDiagnosticCatalog.get('unknown')).toBeNull();
    expect(builtinDiagnosticCatalog.has('unknown')).toBe(false);
    expect(Object.isFrozen(builtinDiagnosticCatalog)).toBe(true);
    expect(Object.isFrozen(builtinDiagnosticCatalog.list())).toBe(true);
  });

  it('throws builtinDiagnostic on an unknown type', () => {
    expect(() => builtinDiagnostic('nope')).toThrow(/Unknown finding type/);
  });
});
