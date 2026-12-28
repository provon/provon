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
  AUTO_ROUTER_MODEL,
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

export type ModelCoverageProblem = 'unavailable' | 'unresolved' | 'unknown';

export interface GuardrailModelRef {
  rule: GuardrailRuleId;
  /** Effective route; an unset rule or policy model resolves to Auto Router. */
  value: string;
  /** Human-readable model name for chips/tooltips. */
  label: string;
  providerLabel?: string;
  /** The rule/policy did not name a model, so Auto Router is used. */
  usesAuto: boolean;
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
  ruleStates: Readonly<Record<GuardrailRuleId, RuleState>>;
  semanticPolicies: readonly SemanticPolicyDraft[];
}

const DEFINITE_PROBLEMS: ReadonlySet<ModelCoverageProblem> = new Set(['unavailable', 'unresolved']);

export function computeGuardrailModelCoverage(
  input: ComputeGuardrailModelCoverageInput,
): GuardrailModelCoverage {
  const { options, manifestsLoaded, ruleStates, semanticPolicies } = input;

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
    const refs = collectRefs(rule, state, semanticPolicies, { options, manifestsLoaded });
    const active = isRuleActive(rule, state, semanticPolicies);
    const gaps = refs.filter((ref) => ref.problem && DEFINITE_PROBLEMS.has(ref.problem));
    const unknown = refs.some((ref) => ref.problem === 'unknown');
    if (active) {
      demandRuleCount += 1;
      if (gaps.length > 0) gapRuleIds.push(rule);
      if (unknown) hasUnknown = true;
    }
    byRule[rule] = buildRuleCoverage(rule, active, refs, gaps);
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
  const usesAuto = explicit === '' || explicit.toLowerCase() === AUTO_ROUTER_MODEL;
  const value = usesAuto ? AUTO_ROUTER_MODEL : explicit;

  const option = findGatewayModelSelectionOption(context.options, value);
  if (!option) {
    return {
      rule,
      value,
      label: usesAuto ? 'Auto' : shortModelLabel(value),
      usesAuto,
      ready: false,
      problem: context.manifestsLoaded ? (usesAuto ? 'unavailable' : 'unresolved') : 'unknown',
    };
  }

  const ready = option.available !== false;
  return {
    rule,
    value: option.value,
    label: option.modelLabel || option.model || value,
    providerLabel: option.providerLabel || undefined,
    usesAuto,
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
): RuleModelCoverage {
  const activeGaps = active ? gaps : [];
  const chip = buildChip(rule, active, refs, activeGaps);
  return {
    rule,
    active,
    refs,
    gaps: activeGaps,
    chipLabel: chip.label,
    chipTone: chip.tone,
    detail: buildDetail(refs, activeGaps),
  };
}

function buildChip(
  rule: GuardrailRuleId,
  active: boolean,
  refs: GuardrailModelRef[],
  gaps: GuardrailModelRef[],
): { label: string | null; tone: RuleModelChipTone } {
  if (refs.length === 0) return { label: null, tone: 'neutral' };

  if (gaps.length > 0) {
    // An inactive rule is not currently broken; keep its assignment muted.
    if (!active) return { label: gapChipLabel(refs), tone: 'neutral' };
    return { label: gaps.length > 1 ? `${gaps.length} need models` : 'Needs model', tone: 'warn' };
  }

  const usable = refs.filter((ref) => ref.problem !== 'unknown');
  const allAuto = refs.every((ref) => ref.usesAuto && ref.ready);
  const distinctValues = new Set(usable.map((ref) => ref.value));

  if (rule === 'semantic' && refs.length > 1) {
    if (distinctValues.size > 1) {
      return { label: `${distinctValues.size} models`, tone: active ? 'ok' : 'neutral' };
    }
  }

  if (allAuto) {
    return { label: 'Auto', tone: 'neutral' };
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
  const unavailable = refs.find(
    (ref) => ref.problem === 'unavailable' || ref.problem === 'unresolved',
  );
  return unavailable?.label || 'Unavailable model';
}

function buildDetail(refs: GuardrailModelRef[], gaps: GuardrailModelRef[]): string {
  if (gaps.length > 0) {
    const gap = gaps[0]!;
    if (gap.usesAuto) {
      return 'Auto Router is not ready. Enable it and connect a compatible model.';
    }
    if (gap.problem === 'unavailable') {
      return `The checker model ${gap.label} is not available. Check its provider credentials.`;
    }
    if (gap.problem === 'unresolved') {
      return `The selected checker model ${gap.label} is not in the current model list.`;
    }
  }
  const explicit = refs.find((ref) => !ref.usesAuto);
  if (explicit) {
    return explicit.providerLabel
      ? `Checker model: ${explicit.label} (${explicit.providerLabel})`
      : `Checker model: ${explicit.label}`;
  }
  return 'Uses Auto Router.';
}

function shortModelLabel(value: string): string {
  const slash = value.lastIndexOf('/');
  return slash >= 0 && slash < value.length - 1 ? value.slice(slash + 1) : value;
}
