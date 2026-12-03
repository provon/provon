import { describe, expect, it } from 'vitest';
import {
  PREDICATE_NUMBER_OPERATORS,
  PREDICATE_STRING_OPERATORS,
  evaluatePredicateRule,
  validatePredicateRule,
  type PredicateFieldRegistry,
} from './predicate-engine.js';

interface Row {
  status: string;
  score: number;
}

const registry = {
  status: {
    id: 'status',
    label: 'Status',
    type: 'string',
    operators: PREDICATE_STRING_OPERATORS,
  },
  score: {
    id: 'score',
    label: 'Score',
    type: 'number',
    operators: PREDICATE_NUMBER_OPERATORS,
  },
} satisfies PredicateFieldRegistry;

const options = {
  source: 'row',
  registry,
  getValue: (row: Row, field: string) => row[field as keyof Row],
};

describe('PredicateRule DSL', () => {
  it('validates and evaluates generic predicate rules against caller-provided fields', () => {
    const rule = {
      version: 1,
      source: 'row',
      where: {
        all: [
          { field: 'status', op: 'eq', value: 'active' },
          { field: 'score', op: 'gte', value: 0.8 },
        ],
      },
    };

    expect(validatePredicateRule(rule, options)).toEqual([]);
    expect(evaluatePredicateRule({ status: 'active', score: 0.9 }, rule, options)).toBe(true);
    expect(evaluatePredicateRule({ status: 'active', score: 0.5 }, rule, options)).toBe(false);
  });

  it('rejects unsupported fields and invalid value types through the registry', () => {
    expect(
      validatePredicateRule(
        {
          version: 1,
          source: 'row',
          where: { all: [{ field: 'score', op: 'gt', value: 'high' }] },
        },
        options,
      ),
    ).toEqual(expect.arrayContaining([expect.stringContaining('requires a finite number')]));

    expect(
      validatePredicateRule(
        {
          version: 1,
          source: 'row',
          where: { all: [{ field: 'unknown', op: 'eq', value: 'x' }] },
        },
        options,
      ),
    ).toEqual(expect.arrayContaining([expect.stringContaining('unsupported field')]));
  });
});
