import type { PolicyAction, Rule, RuleFamilySettings, Trigger } from '@provon/rules';
import { guardrailDescriptor, type GuardrailDescriptor } from './catalog.js';
import { normalizeGuardrailConfig } from './config.js';
import type {
  GuardrailConfig,
  GuardrailDirection,
  GuardrailEvidenceCaptureConfig,
  GuardrailFailureDecision,
  GuardrailRule,
} from './types.js';

/**
 * Lossless projection between neutral enforcement {@link Rule} statements and
 * the guardrails-native {@link GuardrailRule} plugin configuration.
 *
 * The complete native plugin `config` (action, direction, thresholds, redaction
 * and checker settings) is carried verbatim on the deterministic evaluator's
 * `params`, which is the sanctioned domain-specific payload slot. The neutral
 * `actions`/`match`/`adjudication` are derived for capability resolution and
 * the unified UI; the engine projection rebuilds the native config from params
 * so no tunable is lost.
 */

/**
 * Family/owner label for the guardrails rule family in the unified Rules
 * store. This names the product capability (Guardrails); the synchronous
 * request-path mechanism that executes these rules is the guardrail gate,
 * whose capability binding is {@link GUARDRAILS_BINDING_ID}.
 */
export const GUARDRAILS_OWNER = 'guardrails';
/** Capability binding of the synchronous guardrail gate (the on-path PEP). */
export const GUARDRAILS_BINDING_ID = 'guardrail-gate';
const CHECK_RECORD_TARGET = 'check_record';
const FINDINGS_TARGET = 'findings';

const FAILURE_DECISIONS: readonly GuardrailFailureDecision[] = ['allow', 'deny', 'ask'];

function isFailureDecision(value: unknown): value is GuardrailFailureDecision {
  return typeof value === 'string' && (FAILURE_DECISIONS as readonly string[]).includes(value);
}

function primaryTrigger(descriptor: GuardrailDescriptor | null): Trigger {
  if (descriptor && descriptor.directions.length === 1 && descriptor.directions[0] === 'output') {
    return 'model_response_post';
  }
  return 'model_request_pre';
}

function derivedActions(config: Record<string, unknown> | undefined): PolicyAction[] {
  const actions: PolicyAction[] = [
    { verb: 'record', target: CHECK_RECORD_TARGET },
    // Every enabled rule records its hits as Findings in addition to the
    // retained check record/trace.
    { verb: 'emit', target: FINDINGS_TARGET },
  ];
  const action = config?.['action'];
  if (action === 'block') {
    actions.unshift({ verb: 'enforce', decision: 'deny' });
  } else if (action === 'transform') {
    actions.unshift({ verb: 'enforce', decision: 'transform' });
  }
  return actions;
}

function derivedFailPolicy(config: Record<string, unknown> | undefined): 'closed' | 'open' {
  return config?.['onCheckerError'] === 'open' ? 'open' : 'closed';
}

/** Projects one native guardrail plugin rule into a neutral Rule. */
export function guardrailRuleToCanonical(plugin: GuardrailRule): Rule {
  const descriptor = guardrailDescriptor(plugin.id);
  const config = plugin.config;
  const directions: readonly GuardrailDirection[] | undefined = descriptor
    ? [...descriptor.directions]
    : undefined;

  const extensions: Record<string, unknown> = {};
  if (typeof plugin.priority === 'number') extensions['priority'] = plugin.priority;

  return {
    id: plugin.id,
    key: plugin.id,
    enabled: plugin.enabled,
    trigger: primaryTrigger(descriptor),
    ...(directions ? { match: { directions: [...directions] } } : {}),
    evaluators: [
      {
        kind: 'deterministic',
        detector: descriptor?.rule ?? plugin.id,
        ...(config ? { params: { ...config } } : {}),
      },
    ],
    adjudication: { failPolicy: derivedFailPolicy(config) },
    actions: derivedActions(config),
    ...(Object.keys(extensions).length > 0 ? { extensions } : {}),
  };
}

/** Rebuilds one native guardrail plugin rule from a neutral Rule. */
export function canonicalToGuardrailRule(rule: Rule): GuardrailRule {
  const id = rule.key ?? rule.id;
  const deterministic = rule.evaluators.find((evaluator) => evaluator.kind === 'deterministic');
  const params = deterministic?.params;
  const priority = rule.extensions?.['priority'];

  const plugin: GuardrailRule = {
    id,
    enabled: rule.enabled,
    ...(typeof priority === 'number' ? { priority } : {}),
    ...(params ? { config: { ...params } } : {}),
  };
  return plugin;
}

/** Projects many canonical rules back to the ordered native plugin list. */
export function canonicalRulesToGuardrailPlugins(rules: readonly Rule[]): GuardrailRule[] {
  return rules.map(canonicalToGuardrailRule);
}

/** Projects the guardrail-wide config into the neutral family-settings document. */
export function guardrailConfigToFamilySettings(config: GuardrailConfig): RuleFamilySettings {
  const extensions: Record<string, unknown> = {};
  if (config.parallelChecks !== undefined) extensions['parallelChecks'] = config.parallelChecks;

  return {
    ...(config.onEvaluationFailure ? { failurePolicy: config.onEvaluationFailure } : {}),
    ...(config.evidenceCapture ? { evidenceCapture: config.evidenceCapture } : {}),
    ...(Object.keys(extensions).length > 0 ? { extensions } : {}),
  };
}

/** Rebuilds the normalized guardrail-wide config from family settings. */
export function familySettingsToGuardrailConfig(settings: RuleFamilySettings): GuardrailConfig {
  const extensions = settings.extensions ?? {};
  const parallelChecks =
    typeof extensions['parallelChecks'] === 'boolean' ? extensions['parallelChecks'] : undefined;
  const onEvaluationFailure = isFailureDecision(settings.failurePolicy)
    ? settings.failurePolicy
    : undefined;
  const evidenceCapture =
    settings.evidenceCapture && typeof settings.evidenceCapture === 'object'
      ? (settings.evidenceCapture as GuardrailEvidenceCaptureConfig)
      : undefined;

  // The generic `globalMode` family token is intentionally not read: the
  // project-wide Enforce/Audit/Off switch was removed and per-rule action now
  // decides enforcement. Legacy stored values are ignored.
  return normalizeGuardrailConfig({
    ...(parallelChecks !== undefined ? { parallelChecks } : {}),
    ...(onEvaluationFailure ? { onEvaluationFailure } : {}),
    ...(evidenceCapture ? { evidenceCapture } : {}),
  });
}
