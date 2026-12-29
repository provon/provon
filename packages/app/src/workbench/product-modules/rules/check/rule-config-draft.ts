/**
 * Per-rule draft state for the check rules editor.
 *
 * The Rules panel owns one editor for every rule and batches all changes into a
 * single Save action. These pure helpers build the draft from a persisted
 * rule, validate numeric thresholds, detect unsaved changes, and reconstruct
 * the full configuration payload the API expects.
 */
import { normalizeAutoModelRef } from '$lib/gateway/provider-catalog';
import type {
  CheckRule,
  CheckRuleConfiguration,
  SignalOverride,
} from '@provon/checks/rules/definitions';
import { resolveReviewModelUpdate } from './rule-configuration-payload';

export interface RuleConfigDraft {
  /** Newline-separated keyword textarea value. */
  keywordsText: string;
  // Svelte coerces `type="number"` bindings to numbers after editing and to
  // null when cleared; accept the seeded strings plus those runtime values.
  minSignalScore: string | number | null;
  minCheckConfidence: string | number | null;
  reviewModel: string;
  signalOverrides: Partial<Record<string, SignalOverride>>;
}

export interface RuleConfigDraftErrors {
  minSignalScore?: string;
  minCheckConfidence?: string;
}

export interface RuleEditorState {
  enabled: boolean;
  draft: RuleConfigDraft;
}

export function createRuleConfigDraft(rule: CheckRule): RuleConfigDraft {
  const configuration = rule.configuration;
  return {
    keywordsText: configuration.keywords.join('\n'),
    minSignalScore: String(configuration.minSignalScore),
    minCheckConfidence: String(configuration.minCheckConfidence),
    reviewModel: normalizeAutoModelRef(configuration.reviewModel),
    signalOverrides: { ...(configuration.signalOverrides ?? {}) },
  };
}

export function createRuleEditor(rule: CheckRule): RuleEditorState {
  return {
    enabled: rule.status === 'enabled',
    draft: createRuleConfigDraft(rule),
  };
}

export function createRuleEditors(rules: readonly CheckRule[]): Record<string, RuleEditorState> {
  return Object.fromEntries(rules.map((rule) => [rule.id, createRuleEditor(rule)]));
}

function parseUnitValue(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Thresholds are unit-interval numbers (0..1) on the wire. */
export function validateRuleConfigDraft(draft: RuleConfigDraft): RuleConfigDraftErrors {
  const errors: RuleConfigDraftErrors = {};
  const signalScore = parseUnitValue(draft.minSignalScore);
  if (signalScore === null || signalScore < 0 || signalScore > 1) {
    errors.minSignalScore = 'Enter a number between 0 and 1.';
  }
  const confidence = parseUnitValue(draft.minCheckConfidence);
  if (confidence === null || confidence < 0 || confidence > 1) {
    errors.minCheckConfidence = 'Enter a number between 0 and 1.';
  }
  return errors;
}

export function draftKeywords(draft: RuleConfigDraft): string[] {
  return draft.keywordsText
    .split('\n')
    .map((keyword) => keyword.trim())
    .filter(Boolean);
}

/**
 * Reconstruct the full configuration for the PATCH. Fields the card does not
 * edit (discovery policy, lexicon) are carried through from the persisted rule
 * so saving never silently resets them.
 */
export function draftToConfiguration(
  rule: CheckRule,
  draft: RuleConfigDraft,
): CheckRuleConfiguration {
  const current = rule.configuration;
  return {
    keywords: draftKeywords(draft),
    minSignalScore: Number(draft.minSignalScore),
    minCheckConfidence: Number(draft.minCheckConfidence),
    reviewerDiscoveryPolicy: current.reviewerDiscoveryPolicy,
    reviewModel: resolveReviewModelUpdate(draft),
    signalOverrides: draft.signalOverrides,
    lexicon: current.lexicon,
  };
}

function sameSignalOverrides(
  draft: Partial<Record<string, SignalOverride>>,
  persisted: Partial<Record<string, SignalOverride>> | undefined,
): boolean {
  const keys = new Set([...Object.keys(draft), ...Object.keys(persisted ?? {})]);
  for (const key of keys) {
    const next = draft[key];
    const current = persisted?.[key];
    // `enabled === undefined` means "default (on)" on both sides.
    if ((next?.enabled ?? true) !== (current?.enabled ?? true)) return false;
    if ((next?.severity ?? undefined) !== (current?.severity ?? undefined)) return false;
  }
  return true;
}

/** Whether the draft differs from the persisted rule configuration. */
export function isRuleConfigDraftDirty(rule: CheckRule, draft: RuleConfigDraft): boolean {
  const configuration = rule.configuration;
  const keywords = draftKeywords(draft);
  if (
    keywords.length !== configuration.keywords.length ||
    keywords.some((keyword, index) => keyword !== configuration.keywords[index])
  ) {
    return true;
  }
  if (Number(draft.minSignalScore) !== configuration.minSignalScore) return true;
  if (Number(draft.minCheckConfidence) !== configuration.minCheckConfidence) {
    return true;
  }
  if (
    resolveReviewModelUpdate(draft) !==
    resolveReviewModelUpdate({ reviewModel: configuration.reviewModel ?? '' })
  ) {
    return true;
  }
  return !sameSignalOverrides(draft.signalOverrides, configuration.signalOverrides);
}

/** Whether the complete editor differs from the persisted rule. */
export function isRuleEditorDirty(rule: CheckRule, editor: RuleEditorState): boolean {
  if (editor.enabled !== (rule.status === 'enabled')) return true;
  if (Object.keys(validateRuleConfigDraft(editor.draft)).length > 0) return true;
  return isRuleConfigDraftDirty(rule, editor.draft);
}

/**
 * Project a draft into the rule shape used by coverage selectors. Invalid
 * numeric fields become NaN so global presets report `custom` rather than
 * silently comparing against a fallback value.
 */
export function draftPreviewRule(rule: CheckRule, editor: RuleEditorState): CheckRule {
  const draft = editor.draft;
  const minSignalScore = parseUnitValue(draft.minSignalScore);
  const minCheckConfidence = parseUnitValue(draft.minCheckConfidence);
  return {
    ...rule,
    status: editor.enabled ? 'enabled' : 'disabled',
    configuration: {
      ...rule.configuration,
      keywords: draftKeywords(draft),
      minSignalScore: minSignalScore ?? Number.NaN,
      minCheckConfidence: minCheckConfidence ?? Number.NaN,
      reviewModel: resolveReviewModelUpdate(draft),
      signalOverrides: draft.signalOverrides,
    },
  };
}

/** Toggle one signal category; re-enabling with no other override drops the key. */
export function withSignalEnabled(
  overrides: Partial<Record<string, SignalOverride>>,
  kind: string,
  enabled: boolean,
): Partial<Record<string, SignalOverride>> {
  const current = overrides[kind] ?? {};
  if (enabled) {
    const { enabled: _enabled, ...rest } = current;
    return {
      ...overrides,
      [kind]: Object.keys(rest).length > 0 ? rest : undefined,
    };
  }
  return { ...overrides, [kind]: { ...current, enabled: false } };
}

/** Set or clear (when `severity` is undefined) a category severity override. */
export function withSignalSeverity(
  overrides: Partial<Record<string, SignalOverride>>,
  kind: string,
  severity: SignalOverride['severity'] | undefined,
): Partial<Record<string, SignalOverride>> {
  const current = overrides[kind] ?? {};
  if (severity === undefined) {
    const { severity: _severity, ...rest } = current;
    return {
      ...overrides,
      [kind]: Object.keys(rest).length > 0 ? rest : undefined,
    };
  }
  return { ...overrides, [kind]: { ...current, severity } };
}
