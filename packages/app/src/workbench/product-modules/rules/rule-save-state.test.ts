import { describe, expect, it } from 'vitest';
import {
  canRevertRuleSave,
  canRetryRuleSave,
  cleanRuleSave,
  ruleSaveState,
  RULE_SAVED_FLASH_MS,
} from './rule-save-state';

describe('rule save state', () => {
  it('starts clean and quiet', () => {
    expect(cleanRuleSave()).toEqual({ phase: 'clean', error: null });
    expect(canRevertRuleSave(cleanRuleSave())).toBe(false);
    expect(canRetryRuleSave(cleanRuleSave())).toBe(false);
  });

  it('offers revert only for dirty or failed cards', () => {
    expect(canRevertRuleSave(ruleSaveState('dirty'))).toBe(true);
    expect(canRevertRuleSave(ruleSaveState('error', 'boom'))).toBe(true);
    expect(canRevertRuleSave(ruleSaveState('saving'))).toBe(false);
    expect(canRevertRuleSave(ruleSaveState('saved'))).toBe(false);
  });

  it('offers retry only for failed cards', () => {
    expect(canRetryRuleSave(ruleSaveState('error', 'boom'))).toBe(true);
    expect(canRetryRuleSave(ruleSaveState('dirty'))).toBe(false);
    expect(canRetryRuleSave(ruleSaveState('saving'))).toBe(false);
  });

  it('uses a finite saved confirmation window', () => {
    expect(RULE_SAVED_FLASH_MS).toBeGreaterThan(0);
  });
});
