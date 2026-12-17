import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { coerceAction } from './coerce.js';
import { ACTION_VERBS, TRIGGERS } from './rule.js';

describe('rule contract vocabulary', () => {
  it('exposes the frozen trigger and verb sets', () => {
    expect(TRIGGERS).toContain('conversation_settled');
    expect(TRIGGERS).toContain('backfill');
    expect(ACTION_VERBS).toEqual(['enforce', 'record', 'emit', 'write']);
  });

  it('keeps the neutral contract free of product-domain vocabulary', () => {
    // Architectural invariant: the shared statement contract must not name any
    // owning capability domain. Ownership lives on RuleCapability/StoredRule.
    const source = readFileSync(fileURLToPath(new URL('./rule.ts', import.meta.url)), 'utf8');
    expect(source).not.toMatch(/guardrail|diagnostic|memory|finding/i);
  });
});

describe('coerceAction', () => {
  it('passes known verbs through', () => {
    const action = { verb: 'emit', target: 'sink' };
    expect(coerceAction(action)).toEqual(action);
  });

  it('preserves an unknown verb and its raw payload through JSON round trip', () => {
    const incoming = { verb: 'future_action', target: 'new-sink', nested: { keep: true } };
    const coerced = coerceAction(incoming);
    expect(coerced.verb).toBe('future_action');
    expect('raw' in coerced).toBe(true);
    const restored = JSON.parse(JSON.stringify(coerced)) as typeof coerced;
    expect(restored).toEqual(coerced);
  });

  it('preserves non-object values instead of throwing', () => {
    const coerced = coerceAction('nonsense');
    expect(coerced.verb).toBe('');
    expect('raw' in coerced).toBe(true);
  });
});
