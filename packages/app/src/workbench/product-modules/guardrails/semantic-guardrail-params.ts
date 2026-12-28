import { AUTO_ROUTER_MODEL, normalizeAutoModelRef } from '$lib/gateway/provider-catalog';

/**
 * Draft model for the structured multi-policy semantic guardrail editor.
 *
 * Each policy is edited as its own form (id, action, model, policy text,
 * directions, category allowlist, failure policy). Drafts are forgiving while
 * typing — the save endpoint performs strict validation and rejects
 * incomplete or duplicate policies with a field-level error.
 */

export type SemanticDirection = 'input' | 'output';
export type SemanticPolicyAction = 'audit' | 'block';
export type SemanticFailurePolicy = 'open' | 'closed';

export interface SemanticPolicyDraft {
  id: string;
  action: SemanticPolicyAction;
  model: string;
  policy: string;
  directions: SemanticDirection[];
  /** Comma-separated in the editor; split on submit. */
  categoriesText: string;
  /** Comma-separated tool patterns; empty checks every tool call. */
  toolPatternsText: string;
  onCheckerError: SemanticFailurePolicy;
}

export function createSemanticPolicyDraft(
  overrides: Partial<SemanticPolicyDraft> = {},
): SemanticPolicyDraft {
  return {
    id: '',
    action: 'block',
    model: AUTO_ROUTER_MODEL,
    policy: '',
    directions: ['input', 'output'],
    categoriesText: '',
    toolPatternsText: '',
    onCheckerError: 'closed',
    ...overrides,
  };
}

/**
 * Hydrate drafts from the saved `policies[]` plugin config. A policy without a
 * saved model shows Auto Router (`auto`) in the picker.
 */
export function hydrateSemanticPolicyDrafts(saved: unknown): SemanticPolicyDraft[] {
  if (!Array.isArray(saved)) return [createSemanticPolicyDraft()];
  const drafts = saved
    .filter(
      (entry): entry is Record<string, unknown> =>
        typeof entry === 'object' && entry !== null && !Array.isArray(entry),
    )
    .map((entry) =>
      createSemanticPolicyDraft({
        id: typeof entry.id === 'string' ? entry.id : '',
        action: entry.action === 'audit' ? 'audit' : 'block',
        model: normalizeAutoModelRef(typeof entry.model === 'string' ? entry.model : undefined),
        policy: typeof entry.policy === 'string' ? entry.policy : '',
        directions: normalizeDirections(entry.directions),
        categoriesText: Array.isArray(entry.categories)
          ? entry.categories
              .filter((category): category is string => typeof category === 'string')
              .join(', ')
          : '',
        toolPatternsText: Array.isArray(entry.toolPatterns)
          ? entry.toolPatterns
              .filter((pattern): pattern is string => typeof pattern === 'string')
              .join(', ')
          : '',
        onCheckerError: entry.onCheckerError === 'open' ? 'open' : 'closed',
      }),
    );
  return drafts.length > 0 ? drafts : [createSemanticPolicyDraft()];
}

function normalizeDirections(value: unknown): SemanticDirection[] {
  if (!Array.isArray(value)) return ['input', 'output'];
  const directions = value.filter(
    (entry): entry is SemanticDirection => entry === 'input' || entry === 'output',
  );
  return directions.length > 0 ? [...new Set(directions)] : ['input', 'output'];
}

export function togglePolicyDirection(
  draft: SemanticPolicyDraft,
  direction: SemanticDirection,
): void {
  const has = draft.directions.includes(direction);
  if (has) {
    // Never allow the last direction to be removed: a policy with no scope is
    // invalid and the server rejects it.
    if (draft.directions.length === 1) return;
    draft.directions = draft.directions.filter((entry) => entry !== direction);
  } else {
    draft.directions = [...draft.directions, direction];
  }
}

export function splitCategories(categoriesText: string): string[] {
  return categoriesText
    .split(',')
    .map((category) => category.trim())
    .filter(Boolean);
}

/** Map drafts to the `policies[]` payload shape the settings API expects. */
export function serializeSemanticPolicyDrafts(
  drafts: readonly SemanticPolicyDraft[],
): Record<string, unknown>[] {
  return drafts.map((draft) => ({
    id: draft.id.trim(),
    action: draft.action,
    model: normalizeAutoModelRef(draft.model),
    policy: draft.policy.trim(),
    directions: [...draft.directions],
    categories: splitCategories(draft.categoriesText),
    toolPatterns: [...new Set(splitCategories(draft.toolPatternsText))],
    onCheckerError: draft.onCheckerError,
  }));
}

/**
 * A policy is submittable when its required fields are filled in. An unset
 * checker model routes through Auto Router.
 */
export function isSemanticPolicyComplete(draft: SemanticPolicyDraft): boolean {
  return Boolean(draft.id.trim() && draft.policy.trim());
}

/** At least one complete policy means the rule itself is configured. */
export function hasSemanticGuardrailConfig(drafts: readonly SemanticPolicyDraft[]): boolean {
  return drafts.some(isSemanticPolicyComplete);
}

/** Duplicate non-empty ids, so the editor can flag them before the server 400. */
export function duplicateSemanticPolicyIds(drafts: readonly SemanticPolicyDraft[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const draft of drafts) {
    const id = draft.id.trim();
    if (!id) continue;
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  return duplicates;
}
