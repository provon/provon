import {
  MAX_FOCUS_POINTS,
  MAX_FOCUS_POINT_LENGTH,
  type MemoryRule,
  type MemoryRuleConfiguration,
} from '@provon/memory';

/**
 * Editable Memory rule draft. Model refs use an empty string to mean
 * "automatic / project default" so the form can bind a single string value.
 */
export interface MemoryRuleDraft {
  focusPoints: string[];
  screeningModel: string;
  extractionModel: string;
}

export function createMemoryRuleDraft(rule: MemoryRule): MemoryRuleDraft {
  return {
    focusPoints: [...rule.configuration.focusPoints],
    screeningModel: rule.configuration.screeningModel ?? '',
    extractionModel: rule.configuration.extractionModel ?? '',
  };
}

/**
 * Normalize focus-point chips for the editor: NFKC + whitespace collapse,
 * length cap, case-insensitive de-duplication (first casing wins), and the
 * domain's maximum count. Mirrors the server normalization so the dirty check
 * compares like with like.
 */
export function normalizeMemoryFocusPoints(tokens: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of tokens) {
    const value = raw
      .normalize('NFKC')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_FOCUS_POINT_LENGTH);
    if (!value) continue;
    const key = value.toLocaleLowerCase();
    if (seen.has(key)) continue;
    if (result.length >= MAX_FOCUS_POINTS) break;
    seen.add(key);
    result.push(value);
  }
  return result;
}

export function memoryConfigurationFromDraft(draft: MemoryRuleDraft): MemoryRuleConfiguration {
  return {
    focusPoints: [...draft.focusPoints],
    screeningModel: draft.screeningModel.trim() || null,
    extractionModel: draft.extractionModel.trim() || null,
  };
}

/**
 * A draft is valid to persist once it carries at least one focus point. The
 * server would otherwise backfill the built-in defaults for an empty list,
 * which would silently undo the user's removal.
 */
export function validateMemoryDraft(draft: MemoryRuleDraft): string | null {
  if (draft.focusPoints.length === 0) {
    return 'Add at least one focus point so Provon knows what to remember.';
  }
  return null;
}

export function isMemoryDraftDirty(rule: MemoryRule, draft: MemoryRuleDraft): boolean {
  const configuration = memoryConfigurationFromDraft(draft);
  if (configuration.screeningModel !== (rule.configuration.screeningModel ?? null)) return true;
  if (configuration.extractionModel !== (rule.configuration.extractionModel ?? null)) return true;
  const serverPoints = normalizeMemoryFocusPoints(rule.configuration.focusPoints);
  const draftPoints = normalizeMemoryFocusPoints(draft.focusPoints);
  return JSON.stringify(serverPoints) !== JSON.stringify(draftPoints);
}
