import { describe, expect, it } from 'vitest';
import { moveSetupCursor, orderedSetupChoices, toggleSetupChoice } from './register-commands.js';

describe('provon setup multi-select state', () => {
  it('moves the cursor with wrap-around in both directions', () => {
    expect(moveSetupCursor(0, 1)).toBe(1);
    expect(moveSetupCursor(2, 1)).toBe(0);
    expect(moveSetupCursor(0, -1)).toBe(2);
    expect(moveSetupCursor(1, -1)).toBe(0);
  });

  it('toggles individual paths without mutating the previous selection', () => {
    const empty = new Set<'gateway' | 'guard' | 'ingest'>();
    const withGuard = toggleSetupChoice(empty, 'guard');
    expect([...withGuard]).toEqual(['guard']);
    expect([...empty]).toEqual([]);
    expect([...toggleSetupChoice(withGuard, 'guard')]).toEqual([]);
  });

  it('returns selected paths in dependency order regardless of toggle order', () => {
    let selected = new Set<'gateway' | 'guard' | 'ingest'>();
    selected = toggleSetupChoice(selected, 'ingest');
    selected = toggleSetupChoice(selected, 'gateway');
    expect(orderedSetupChoices(selected)).toEqual(['gateway', 'ingest']);
  });
});
