import { GUARDRAIL_CATALOG, GUARDRAIL_PLUGIN_IDS, type GuardrailRuleId } from './catalog.js';
import { normalizeGuardrailEvidenceCapture } from './evidence-capture.js';
import type { GuardrailEvidenceCaptureConfig } from './evidence-capture.js';
import {
  GUARDRAIL_ACTIONS,
  type GuardrailAction,
  type GuardrailFailureDecision,
  type GuardrailMode,
} from './types.js';

/** Versioned document exchanged by Workbench, API and CLI. */
export const GUARDRAIL_PROFILE_SCHEMA = 'provon.guardrails/v1';

export interface GuardrailProfileEntry {
  rule: GuardrailRuleId;
  enabled: boolean;
  action: GuardrailAction;
  params: Record<string, unknown>;
}

export interface GuardrailProfile {
  schema: typeof GUARDRAIL_PROFILE_SCHEMA;
  mode: GuardrailMode;
  parallelChecks?: boolean;
  /** Host action when an agent-hook review fails; the boundary defaults to `ask`. */
  onEvaluationFailure?: GuardrailFailureDecision;
  /** Guardrail evidence retention policy (which decisions are captured). */
  evidenceCapture?: GuardrailEvidenceCaptureConfig;
  rules: GuardrailProfileEntry[];
}

/** Structural parse error carrying the JSON path that failed. */
export class GuardrailProfileError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = 'GuardrailProfileError';
    this.path = path;
  }
}

const RULE_ORDER = new Map<GuardrailRuleId, number>(
  GUARDRAIL_CATALOG.map((descriptor, index) => [descriptor.rule, index]),
);

const MODES: readonly GuardrailMode[] = ['off', 'audit', 'enforce'];

/**
 * Parses the transferable guardrail profile. Structural rules only: rule-name
 * identity, actions, duplicates and schema version. Parameter validation stays
 * on the server, where it runs against the same settings endpoint as manual
 * edits.
 */
export function parseGuardrailProfile(value: unknown): GuardrailProfile {
  if (!isRecord(value)) throw new GuardrailProfileError('profile', 'must be a JSON object');

  const schema = value.schema ?? GUARDRAIL_PROFILE_SCHEMA;
  if (schema !== GUARDRAIL_PROFILE_SCHEMA) {
    throw new GuardrailProfileError(
      'schema',
      `unsupported schema ${JSON.stringify(schema)}; expected ${GUARDRAIL_PROFILE_SCHEMA}`,
    );
  }

  if (typeof value.mode !== 'string' || !MODES.includes(value.mode as GuardrailMode)) {
    throw new GuardrailProfileError(
      'mode',
      `must be one of ${MODES.join(', ')}, got ${JSON.stringify(value.mode)}`,
    );
  }

  if (value.parallelChecks !== undefined && typeof value.parallelChecks !== 'boolean') {
    throw new GuardrailProfileError('parallelChecks', 'must be a boolean');
  }

  const onEvaluationFailure = value.onEvaluationFailure;
  if (
    onEvaluationFailure !== undefined &&
    onEvaluationFailure !== 'allow' &&
    onEvaluationFailure !== 'deny' &&
    onEvaluationFailure !== 'ask'
  ) {
    throw new GuardrailProfileError('onEvaluationFailure', 'must be allow, deny, or ask');
  }

  if (!Array.isArray(value.rules)) {
    throw new GuardrailProfileError('rules', 'must be an array');
  }

  const evidenceCapture =
    value.evidenceCapture === undefined
      ? undefined
      : normalizeGuardrailEvidenceCapture(value.evidenceCapture);

  const seen = new Set<GuardrailRuleId>();
  const rules: GuardrailProfileEntry[] = [];
  value.rules.forEach((entry, index) => {
    const path = `rules[${index}]`;
    if (!isRecord(entry)) throw new GuardrailProfileError(path, 'must be an object');

    const rule = entry.rule;
    if (typeof rule !== 'string' || !(rule in GUARDRAIL_PLUGIN_IDS)) {
      throw new GuardrailProfileError(`${path}.rule`, `unknown rule type ${JSON.stringify(rule)}`);
    }
    const ruleId = rule as GuardrailRuleId;
    if (seen.has(ruleId)) {
      throw new GuardrailProfileError(`${path}.rule`, `duplicate rule type ${ruleId}`);
    }
    seen.add(ruleId);

    if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') {
      throw new GuardrailProfileError(`${path}.enabled`, 'must be a boolean');
    }

    const action = entry.action ?? 'audit';
    if (typeof action !== 'string' || !GUARDRAIL_ACTIONS.includes(action as GuardrailAction)) {
      throw new GuardrailProfileError(
        `${path}.action`,
        `must be one of ${GUARDRAIL_ACTIONS.join(', ')}, got ${JSON.stringify(action)}`,
      );
    }

    if (entry.params !== undefined && !isRecord(entry.params)) {
      throw new GuardrailProfileError(`${path}.params`, 'must be an object');
    }

    rules.push({
      rule: ruleId,
      enabled: entry.enabled !== false,
      action: action as GuardrailAction,
      params: isRecord(entry.params) ? entry.params : {},
    });
  });

  return {
    schema: GUARDRAIL_PROFILE_SCHEMA,
    mode: value.mode as GuardrailMode,
    ...(value.parallelChecks === undefined ? {} : { parallelChecks: value.parallelChecks }),
    ...(onEvaluationFailure === undefined ? {} : { onEvaluationFailure }),
    ...(evidenceCapture === undefined ? {} : { evidenceCapture }),
    rules: orderGuardrailProfileEntries(rules),
  };
}

/** Stable, catalog-ordered JSON so exported profiles diff cleanly. */
export function serializeGuardrailProfile(profile: GuardrailProfile): string {
  return `${JSON.stringify(
    {
      schema: GUARDRAIL_PROFILE_SCHEMA,
      mode: profile.mode,
      ...(profile.parallelChecks === undefined ? {} : { parallelChecks: profile.parallelChecks }),
      ...(profile.onEvaluationFailure === undefined
        ? {}
        : { onEvaluationFailure: profile.onEvaluationFailure }),
      ...(profile.evidenceCapture === undefined
        ? {}
        : { evidenceCapture: profile.evidenceCapture }),
      rules: orderGuardrailProfileEntries(profile.rules).map((entry) => ({
        rule: entry.rule,
        enabled: entry.enabled,
        action: entry.action,
        params: entry.params,
      })),
    },
    null,
    2,
  )}\n`;
}

export function orderGuardrailProfileEntries(
  rules: readonly GuardrailProfileEntry[],
): GuardrailProfileEntry[] {
  return [...rules].sort(
    (left, right) => (RULE_ORDER.get(left.rule) ?? 0) - (RULE_ORDER.get(right.rule) ?? 0),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
