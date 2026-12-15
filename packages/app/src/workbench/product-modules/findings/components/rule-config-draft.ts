/**
 * Per-rule configuration draft state for the diagnostic rules drawer.
 *
 * The drawer renders every rule as an always-expanded card, so each card owns
 * an independent draft instead of one shared form. These pure helpers build
 * the draft from a persisted rule, validate numeric thresholds, detect unsaved
 * changes, and reconstruct the full configuration payload the API expects.
 */
import type {
  DiagnosticRule,
  DiagnosticRuleConfiguration,
  SignalOverride,
} from '@provon/diagnostics/rules/definitions';
import {
  deriveUseDefaultReviewModel,
  resolveReviewModelUpdate,
} from './rule-configuration-payload';

export interface RuleConfigDraft {
  /** Newline-separated keyword textarea value. */
  keywordsText: string;
  // Svelte coerces `type="number"` bindings to numbers after editing and to
  // null when cleared; accept the seeded strings plus those runtime values.
  minSignalScore: string | number | null;
  minDiagnosticConfidence: string | number | null;
  reviewModel: string;
  useDefaultModel: boolean;
  signalOverrides: Partial<Record<string, SignalOverride>>;
}

export interface RuleConfigDraftErrors {
  minSignalScore?: string;
  minDiagnosticConfidence?: string;
}

export function createRuleConfigDraft(rule: DiagnosticRule): RuleConfigDraft {
  const configuration = rule.configuration;
  return {
    keywordsText: configuration.keywords.join('\n'),
    minSignalScore: String(configuration.minSignalScore),
    minDiagnosticConfidence: String(configuration.minDiagnosticConfidence),
    reviewModel: configuration.reviewModel ?? '',
    useDefaultModel: deriveUseDefaultReviewModel(configuration),
    signalOverrides: { ...(configuration.signalOverrides ?? {}) },
  };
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
  const confidence = parseUnitValue(draft.minDiagnosticConfidence);
  if (confidence === null || confidence < 0 || confidence > 1) {
    errors.minDiagnosticConfidence = 'Enter a number between 0 and 1.';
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
  rule: DiagnosticRule,
  draft: RuleConfigDraft,
): DiagnosticRuleConfiguration {
  const current = rule.configuration;
  return {
    keywords: draftKeywords(draft),
    minSignalScore: Number(draft.minSignalScore),
    minDiagnosticConfidence: Number(draft.minDiagnosticConfidence),
    reviewerDiscoveryPolicy: current.reviewerDiscoveryPolicy,
    reviewModel: resolveReviewModelUpdate({
      useDefaultModel: draft.useDefaultModel,
      reviewModel: draft.reviewModel,
    }),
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
export function isRuleConfigDraftDirty(rule: DiagnosticRule, draft: RuleConfigDraft): boolean {
  const configuration = rule.configuration;
  const keywords = draftKeywords(draft);
  if (
    keywords.length !== configuration.keywords.length ||
    keywords.some((keyword, index) => keyword !== configuration.keywords[index])
  ) {
    return true;
  }
  if (Number(draft.minSignalScore) !== configuration.minSignalScore) return true;
  if (Number(draft.minDiagnosticConfidence) !== configuration.minDiagnosticConfidence) {
    return true;
  }
  if (
    resolveReviewModelUpdate({
      useDefaultModel: draft.useDefaultModel,
      reviewModel: draft.reviewModel,
    }) !== (configuration.reviewModel ?? null)
  ) {
    return true;
  }
  return !sameSignalOverrides(draft.signalOverrides, configuration.signalOverrides);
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
