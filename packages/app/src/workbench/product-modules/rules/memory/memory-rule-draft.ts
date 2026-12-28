import {
  MAX_FOCUS_POINTS,
  MAX_FOCUS_POINT_LENGTH,
  type MemoryRule,
  type MemoryRuleConfiguration,
} from '@provon/memory';

/**
 * Editable Memory rule draft. The model ref is the picker value, so an
 * unpinned rule shows `auto` (Auto Router) instead of an empty placeholder.
 */
export interface MemoryRuleDraft {
  focusPoints: string[];
  extractionModel: string;
}

const AUTO_ROUTER_MODEL = 'auto';

function isAutoRouterRef(value: string): boolean {
  return value.toLowerCase() === AUTO_ROUTER_MODEL;
}

export function createMemoryRuleDraft(rule: MemoryRule): MemoryRuleDraft {
  const modelRef = rule.configuration.extractionModel?.trim();
  return {
    focusPoints: [...rule.configuration.focusPoints],
    extractionModel: modelRef && !isAutoRouterRef(modelRef) ? modelRef : AUTO_ROUTER_MODEL,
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
  const modelRef = draft.extractionModel.trim();
  return {
    focusPoints: [...draft.focusPoints],
    extractionModel: modelRef && !isAutoRouterRef(modelRef) ? modelRef : null,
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
  const savedModel = rule.configuration.extractionModel?.trim() ?? '';
  const savedModelRef = savedModel && !isAutoRouterRef(savedModel) ? savedModel : null;
  if (configuration.extractionModel !== savedModelRef) return true;
  const serverPoints = normalizeMemoryFocusPoints(rule.configuration.focusPoints);
  const draftPoints = normalizeMemoryFocusPoints(draft.focusPoints);
  return JSON.stringify(serverPoints) !== JSON.stringify(draftPoints);
}
