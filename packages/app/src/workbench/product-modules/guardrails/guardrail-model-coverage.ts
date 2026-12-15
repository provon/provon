/**
 * Projection of the guardrails' model dependencies onto the project model
 * selection manifest.
 *
 * The header Models entry and the collapsed rule rows read this single view
 * model so the answer to "are the model-backed checks covered" is derived in
 * one place. It is framework-free and deliberately forgiving: while the
 * selection manifests are unavailable, unresolved references are reported as
 * `unknown` rather than as hard gaps so a failed read never paints a false
 * alarm.
 */

import {
  findGatewayModelSelectionOption,
  type GatewayModelOption,
} from '$lib/gateway/provider-catalog';
import type { GuardrailRuleId } from './guardrail-rules';
import type { RuleState } from './guardrail-rule-state';
import { isSemanticPolicyComplete, type SemanticPolicyDraft } from './semantic-guardrail-params';

/** Rules whose evaluation calls a model. Every other rule runs locally. */
export const MODEL_BACKED_RULE_IDS: readonly GuardrailRuleId[] = [
  'action_authorization',
  'injection',
  'content_safety',
  'semantic',
];

export type ModelCoverageProblem = 'missing' | 'unavailable' | 'unresolved' | 'unknown';

export interface GuardrailModelRef {
  rule: GuardrailRuleId;
  /** Effective route after falling back to the project default. */
  value: string;
  /** Human-readable model name for chips/tooltips. */
  label: string;
  providerLabel?: string;
  /** The rule/policy did not name a model, so the project default was used. */
  usesDefault: boolean;
  /** Whether the resolved model is currently runnable. */
  ready: boolean;
  problem?: ModelCoverageProblem;
}

export type RuleModelChipTone = 'ok' | 'warn' | 'neutral';

export interface RuleModelCoverage {
  rule: GuardrailRuleId;
  /** The rule switch is on and it has at least one runnable model check. */
  active: boolean;
  /** Effective model references (complete semantic policies only). */
  refs: GuardrailModelRef[];
  /** Definite problems that must warn while the rule is active. */
  gaps: GuardrailModelRef[];
  /** Short collapsed-row chip text; null when there is nothing to show. */
  chipLabel: string | null;
  chipTone: RuleModelChipTone;
  /** Longer explanation for the chip tooltip. */
  detail: string;
}

export type GuardrailModelCoverageStatus = 'no-demand' | 'covered' | 'gap' | 'unknown';

export interface GuardrailModelCoverage {
  status: GuardrailModelCoverageStatus;
  /** Concrete ready checker models, excluding the Auto Router entry. */
  readyModelCount: number;
  /** Whether the Auto Router route itself is ready. */
  autoRouterReady: boolean;
  defaultModel: string;
  defaultModelLabel: string;
  /** Enabled model-backed rules that currently run model checks. */
  demandRuleCount: number;
  /** Active rules with a definite model gap. */
  gapRuleIds: GuardrailRuleId[];
  byRule: Record<GuardrailRuleId, RuleModelCoverage>;
}

export interface ComputeGuardrailModelCoverageInput {
  options: readonly GatewayModelOption[];
  /** Both selection manifests loaded successfully. */
  manifestsLoaded: boolean;
  defaultCheckerModel: string;
  ruleStates: Readonly<Record<GuardrailRuleId, RuleState>>;
  semanticPolicies: readonly SemanticPolicyDraft[];
}

const DEFINITE_PROBLEMS: ReadonlySet<ModelCoverageProblem> = new Set([
  'missing',
  'unavailable',
  'unresolved',
]);

export function computeGuardrailModelCoverage(
  input: ComputeGuardrailModelCoverageInput,
): GuardrailModelCoverage {
  const { options, manifestsLoaded, ruleStates, semanticPolicies } = input;
  const defaultModel = input.defaultCheckerModel.trim();
  const defaultOption = findGatewayModelSelectionOption(options, defaultModel);
  const defaultModelLabel = defaultOption?.modelLabel || defaultOption?.model || defaultModel;

  const readyModelCount = options.filter(
    (option) => option.available !== false && option.source !== 'auto-router',
  ).length;
  const autoRouterReady = options.some(
    (option) => option.source === 'auto-router' && option.available !== false,
  );

  const byRule = {} as Record<GuardrailRuleId, RuleModelCoverage>;
  const gapRuleIds: GuardrailRuleId[] = [];
  let demandRuleCount = 0;
  let hasUnknown = false;

  for (const rule of MODEL_BACKED_RULE_IDS) {
    const state = ruleStates[rule];
    const refs = collectRefs(rule, state, semanticPolicies, {
      options,
      manifestsLoaded,
      defaultModel,
    });
    const active = isRuleActive(rule, state, semanticPolicies);
    const gaps = refs.filter((ref) => ref.problem && DEFINITE_PROBLEMS.has(ref.problem));
    const unknown = refs.some((ref) => ref.problem === 'unknown');
    if (active) {
      demandRuleCount += 1;
      if (gaps.length > 0) gapRuleIds.push(rule);
      if (unknown) hasUnknown = true;
    }
    byRule[rule] = buildRuleCoverage(rule, active, refs, gaps, {
      defaultModel,
      defaultModelLabel,
    });
  }

  let status: GuardrailModelCoverageStatus;
  if (gapRuleIds.length > 0) status = 'gap';
  else if (demandRuleCount === 0) status = 'no-demand';
  else if (hasUnknown) status = 'unknown';
  else status = 'covered';

  return {
    status,
    readyModelCount,
    autoRouterReady,
    defaultModel,
    defaultModelLabel,
    demandRuleCount,
    gapRuleIds,
    byRule,
  };
}

/** One distinct checker model rendered in the header avatar stack. */
export interface GuardrailModelStackEntry {
  /** Effective model route; the de-duplication key. */
  value: string;
  label: string;
  /** Vendor icon URL resolved from the catalog; empty when unresolved. */
  iconHref: string;
  ready: boolean;
}

/**
 * Distinct models actually used by *active* model-backed checks, in rule
 * order. The header Models chip mirrors the Findings Trackers avatar stack:
 * it must show the concrete checker models rather than every catalog option.
 * Unresolved (e.g. manifests not loaded) references are retained so the stack
 * never collapses to an empty glyph on a failed read; the component falls
 * back to a generic icon for empty `iconHref`.
 */
export function selectGuardrailModelStack(
  coverage: GuardrailModelCoverage,
  options: readonly GatewayModelOption[],
): GuardrailModelStackEntry[] {
  const entries: GuardrailModelStackEntry[] = [];
  const seen = new Set<string>();

  for (const ruleId of MODEL_BACKED_RULE_IDS) {
    const rule = coverage.byRule[ruleId];
    if (!rule?.active) continue;
    for (const ref of rule.refs) {
      if (!ref.value || seen.has(ref.value)) continue;
      seen.add(ref.value);
      const option = findGatewayModelSelectionOption(options, ref.value);
      entries.push({
        value: ref.value,
        label: option?.modelLabel || ref.label || ref.value,
        iconHref: option?.iconHref ?? '',
        ready: ref.ready,
      });
    }
  }

  return entries;
}

interface ResolveContext {
  options: readonly GatewayModelOption[];
  manifestsLoaded: boolean;
  defaultModel: string;
}

function collectRefs(
  rule: GuardrailRuleId,
  state: RuleState | undefined,
  semanticPolicies: readonly SemanticPolicyDraft[],
  context: ResolveContext,
): GuardrailModelRef[] {
  if (rule === 'semantic') {
    return semanticPolicies
      .filter(isSemanticPolicyComplete)
      .map((policy) => resolveRef(rule, policy.model, context));
  }
  // action_authorization has no per-rule picker; an optional saved `model`
  // param is still honored if present.
  const explicit = state?.params?.model;
  return [resolveRef(rule, typeof explicit === 'string' ? explicit : '', context)];
}

function resolveRef(
  rule: GuardrailRuleId,
  explicitValue: unknown,
  context: ResolveContext,
): GuardrailModelRef {
  const explicit = typeof explicitValue === 'string' ? explicitValue.trim() : '';
  const usesDefault = explicit === '';
  const value = explicit || context.defaultModel;

  if (!value) {
    // An empty default is only a definite gap when both manifests actually
    // loaded; a failed read leaves the default unknown, never a false alarm.
    return {
      rule,
      value: '',
      label: '',
      usesDefault,
      ready: false,
      problem: context.manifestsLoaded ? 'missing' : 'unknown',
    };
  }

  const option = findGatewayModelSelectionOption(context.options, value);
  if (!option) {
    return {
      rule,
      value,
      label: shortModelLabel(value),
      usesDefault,
      ready: false,
      problem: context.manifestsLoaded ? 'unresolved' : 'unknown',
    };
  }

  const ready = option.available !== false;
  return {
    rule,
    value: option.value,
    label: option.modelLabel || option.model || value,
    providerLabel: option.providerLabel || undefined,
    usesDefault,
    ready,
    ...(ready ? {} : { problem: 'unavailable' as const }),
  };
}

function isRuleActive(
  rule: GuardrailRuleId,
  state: RuleState | undefined,
  semanticPolicies: readonly SemanticPolicyDraft[],
): boolean {
  if (!state?.enabled) return false;
  if (rule !== 'semantic') return true;
  return semanticPolicies.some(isSemanticPolicyComplete);
}

function buildRuleCoverage(
  rule: GuardrailRuleId,
  active: boolean,
  refs: GuardrailModelRef[],
  gaps: GuardrailModelRef[],
  defaults: { defaultModel: string; defaultModelLabel: string },
): RuleModelCoverage {
  const activeGaps = active ? gaps : [];
  const chip = buildChip(rule, active, refs, activeGaps, defaults);
  return {
    rule,
    active,
    refs,
    gaps: activeGaps,
    chipLabel: chip.label,
    chipTone: chip.tone,
    detail: buildDetail(rule, refs, activeGaps, defaults),
  };
}

function buildChip(
  rule: GuardrailRuleId,
  active: boolean,
  refs: GuardrailModelRef[],
  gaps: GuardrailModelRef[],
  defaults: { defaultModel: string; defaultModelLabel: string },
): { label: string | null; tone: RuleModelChipTone } {
  if (refs.length === 0) return { label: null, tone: 'neutral' };

  if (gaps.length > 0) {
    // An inactive rule is not currently broken; keep its assignment muted.
    if (!active) return { label: gapChipLabel(refs), tone: 'neutral' };
    return { label: gaps.length > 1 ? `${gaps.length} need models` : 'Needs model', tone: 'warn' };
  }

  const usable = refs.filter((ref) => ref.problem !== 'unknown');
  const allDefault = refs.every((ref) => ref.usesDefault && ref.ready);
  const distinctValues = new Set(usable.map((ref) => ref.value));

  if (rule === 'semantic' && refs.length > 1) {
    if (distinctValues.size > 1) {
      return { label: `${distinctValues.size} models`, tone: active ? 'ok' : 'neutral' };
    }
  }

  if (allDefault && defaults.defaultModel) {
    return { label: 'Default', tone: 'neutral' };
  }

  const single = usable[0];
  if (single) {
    return { label: single.label || 'Model', tone: active ? 'ok' : 'neutral' };
  }
  const unknown = refs.find((ref) => ref.problem === 'unknown' && ref.label);
  if (unknown) return { label: unknown.label, tone: 'neutral' };
  return { label: gapChipLabel(refs), tone: 'neutral' };
}

function gapChipLabel(refs: GuardrailModelRef[]): string {
  const missing = refs.find((ref) => ref.problem === 'missing');
  if (missing) return 'No model';
  const unavailable = refs.find(
    (ref) => ref.problem === 'unavailable' || ref.problem === 'unresolved',
  );
  return unavailable?.label || 'Unavailable model';
}

function buildDetail(
  rule: GuardrailRuleId,
  refs: GuardrailModelRef[],
  gaps: GuardrailModelRef[],
  defaults: { defaultModel: string; defaultModelLabel: string },
): string {
  if (gaps.length > 0) {
    const problem = gaps[0]?.problem;
    if (problem === 'missing') {
      return 'No checker model is configured and the project default is not set.';
    }
    if (problem === 'unavailable') {
      return `The checker model ${gaps[0]?.label ?? ''} is not available. Check its provider credentials.`;
    }
    if (problem === 'unresolved') {
      return `The selected checker model ${gaps[0]?.label ?? ''} is not in the current model list.`;
    }
  }
  const explicit = refs.find((ref) => !ref.usesDefault);
  if (explicit) {
    return explicit.providerLabel
      ? `Checker model: ${explicit.label} (${explicit.providerLabel})`
      : `Checker model: ${explicit.label}`;
  }
  if (defaults.defaultModelLabel) {
    return `Uses the project default checker model: ${defaults.defaultModelLabel}.`;
  }
  return 'Uses the project default checker model.';
}

function shortModelLabel(value: string): string {
  const slash = value.lastIndexOf('/');
  return slash >= 0 && slash < value.length - 1 ? value.slice(slash + 1) : value;
}
