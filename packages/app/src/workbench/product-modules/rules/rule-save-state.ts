/**
 * Per-card persistence state shared by every rule family.
 *
 * The Rules section is a set of independent rule resources, so saving is owned
 * by each card rather than a page-level bar. The phase describes only the
 * persistence axis; it is deliberately separate from the rule's effective
 * posture (Log / Block / Checking) and from field validation.
 *
 * - clean:    no pending local edits and no recent confirmation.
 * - dirty:    local edits differ from the last confirmed server state.
 * - saving:   a PATCH is in flight for this card.
 * - saved:    the last write succeeded; the UI briefly shows confirmation
 *             before returning to clean.
 * - error:    the last write failed or the draft cannot be persisted.
 */
export type RuleSavePhase = 'clean' | 'dirty' | 'saving' | 'saved' | 'error';

export interface RuleSaveState {
  phase: RuleSavePhase;
  error: string | null;
}

/** How long the inline "Saved" confirmation stays before collapsing. */
export const RULE_SAVED_FLASH_MS = 1600;

export function cleanRuleSave(): RuleSaveState {
  return { phase: 'clean', error: null };
}

export function ruleSaveState(phase: RuleSavePhase, error: string | null = null): RuleSaveState {
  return { phase, error };
}

/** Revert discards unconfirmed local edits; offered while dirty or failed. */
export function canRevertRuleSave(state: RuleSaveState): boolean {
  return state.phase === 'dirty' || state.phase === 'error';
}

/** Retry re-issues the failed write. */
export function canRetryRuleSave(state: RuleSaveState): boolean {
  return state.phase === 'error';
}
