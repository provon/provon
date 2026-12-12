import { describe, expect, it } from 'vitest';
import {
  moveSetupCursor,
  orderedSetupChoices,
  parseSetupSelection,
  toggleSetupChoice,
} from './register-commands.js';

describe('provon setup multi-select state', () => {
  it('moves the cursor with wrap-around in both directions', () => {
    expect(moveSetupCursor(0, 1)).toBe(1);
    expect(moveSetupCursor(1, 1)).toBe(0);
    expect(moveSetupCursor(0, -1)).toBe(1);
    expect(moveSetupCursor(1, -1)).toBe(0);
  });

  it('toggles individual paths without mutating the previous selection', () => {
    const empty = new Set<'guard' | 'ingest'>();
    const withGuard = toggleSetupChoice(empty, 'guard');
    expect([...withGuard]).toEqual(['guard']);
    expect([...empty]).toEqual([]);
    expect([...toggleSetupChoice(withGuard, 'guard')]).toEqual([]);
  });

  it('returns selected paths in dependency order regardless of toggle order', () => {
    let selected = new Set<'guard' | 'ingest'>();
    selected = toggleSetupChoice(selected, 'ingest');
    selected = toggleSetupChoice(selected, 'guard');
    expect(orderedSetupChoices(selected)).toEqual(['guard', 'ingest']);
  });

  it('accepts numeric, name, comma and space selection forms', () => {
    expect(parseSetupSelection('1,2')).toEqual(['guard', 'ingest']);
    expect(parseSetupSelection('guard,ingest')).toEqual(['guard', 'ingest']);
    expect(parseSetupSelection('guard ingest')).toEqual(['guard', 'ingest']);
    expect(parseSetupSelection('2 1')).toEqual(['guard', 'ingest']);
    expect(parseSetupSelection('2,1,1')).toEqual(['guard', 'ingest']);
  });

  it('rejects unknown selections', () => {
    expect(parseSetupSelection('3')).toBeNull();
    expect(parseSetupSelection('hooks')).toBeNull();
    expect(parseSetupSelection('gateway')).toBeNull();
    expect(parseSetupSelection('  ')).toBeNull();
  });
});
