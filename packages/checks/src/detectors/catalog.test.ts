import { describe, expect, it } from 'vitest';

import { builtinCheck, builtinCheckCatalog } from './catalog.js';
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

describe('builtin check catalog', () => {
  it('exposes exactly the 14 unified types in FINDING_TYPES order', () => {
    const types = builtinCheckCatalog.list().map((d) => d.type);
    expect(types).toEqual([...FINDING_TYPES]);
    expect(types).toHaveLength(14);
  });

  it('carries the static taxonomy contract for every type', () => {
    for (const definition of builtinCheckCatalog.list()) {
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
      const definition = builtinCheck(type);
      const expectRuleSignal = !REVIEW_DISCOVERABLE_ONLY.has(type);
      expect(definition.ruleSignal).toBe(expectRuleSignal);
    }
  });

  it('separates rule-signal types from review-discoverable types', () => {
    const ruleTypes = builtinCheckCatalog.ruleSignalTypes();
    const discoverable = builtinCheckCatalog.reviewDiscoverableTypes();
    expect(new Set(ruleTypes)).toEqual(
      new Set(FINDING_TYPES.filter((t) => !REVIEW_DISCOVERABLE_ONLY.has(t))),
    );
    expect(discoverable).toEqual(FINDING_TYPES.filter((t) => REVIEW_DISCOVERABLE_ONLY.has(t)));
  });

  it('provides immutable lookup semantics', () => {
    expect(builtinCheckCatalog.has('runtime-interruption')).toBe(true);
    expect(builtinCheck('runtime-interruption').label).toBeTruthy();
    expect(builtinCheckCatalog.get('unknown')).toBeNull();
    expect(builtinCheckCatalog.has('unknown')).toBe(false);
    expect(Object.isFrozen(builtinCheckCatalog)).toBe(true);
    expect(Object.isFrozen(builtinCheckCatalog.list())).toBe(true);
  });

  it('throws builtinCheck on an unknown type', () => {
    expect(() => builtinCheck('nope')).toThrow(/Unknown finding type/);
  });
});
