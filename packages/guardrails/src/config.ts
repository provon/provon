import { isRecord } from './json.js';
import { normalizeGuardrailEvidenceCapture } from './evidence-capture.js';
import { normalizeGuardrailRecordDestination } from './recording.js';
import { assertGuardrailConfig } from './validation.js';
import type { GuardrailConfig, GuardrailFailureDecision, GuardrailRule } from './types.js';

/**
 * Normalizes the project-wide guardrail settings. The global Enforce/Audit/Off
 * switch has been removed: enforcement is determined by each rule's
 * `enabled` + `config.action`. A legacy stored/imported `mode` key is an
 * unknown key and is silently dropped rather than forwarded.
 */
export function normalizeGuardrailConfig(value: unknown): GuardrailConfig {
  const record = isRecord(value) ? value : {};
  const parallelChecks =
    typeof record.parallelChecks === 'boolean' ? record.parallelChecks : undefined;
  const onEvaluationFailure = failureDecision(record.onEvaluationFailure);
  return {
    ...(parallelChecks === undefined ? {} : { parallelChecks }),
    ...(onEvaluationFailure === undefined ? {} : { onEvaluationFailure }),
    ...(record.evidenceCapture === undefined
      ? {}
      : { evidenceCapture: normalizeGuardrailEvidenceCapture(record.evidenceCapture) }),
  };
}

/**
 * Only an explicit choice is stored; the boundary applies its own `ask` default
 * so untouched project settings keep their original shape.
 */
function failureDecision(value: unknown): GuardrailFailureDecision | undefined {
  return value === 'allow' || value === 'deny' || value === 'ask' ? value : undefined;
}

/**
 * Normalizes the configured guardrail rule list and rejects invalid rule
 * parameters at the write boundary. This is the guardrails-owned counterpart of
 * the generic plugin-shape normalization in `@provon/gateway/settings/plugins`:
 * gateway must not know rule semantics, so rule validation lives here and the
 * composition/persistence layer invokes this after the generic shape pass.
 *
 * Kept apart from {@link normalizeGuardrailConfig} so readers that only need the
 * rule list (for example MCP tool checks) do not load the evidence-capture
 * defaults.
 */
export function normalizeGuardrailRules(value: unknown): GuardrailRule[] {
  const entries = Array.isArray(value) ? value : [];
  const byId = new Map<string, GuardrailRule>();
  for (const raw of entries) {
    if (!isRecord(raw)) continue;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!id) continue;
    const priority = normalizePriority(raw.priority);
    const config = isRecord(raw.config) ? raw.config : undefined;
    if (raw.enabled !== false) assertGuardrailConfig(id, config);
    const recordDestination = normalizeGuardrailRecordDestination(raw.recordDestination);
    byId.set(id, {
      id,
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
      ...(priority !== null ? { priority } : {}),
      ...(config ? { config } : {}),
      ...(recordDestination === 'finding' ? { recordDestination } : {}),
    });
  }
  return [...byId.values()];
}

/**
 * Validates the explicit ordering knob. Out-of-range or non-integer values are
 * omitted so evaluation-order falls back to the rule's catalog slot rather than
 * being silently clamped to an extreme boundary. This mirrors the domain-neutral
 * plugin-shape normalization in `@provon/gateway/settings/plugins`; the two
 * cannot share a helper because guardrails depends only on telemetry-schema.
 */
function normalizePriority(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000
    ? value
    : null;
}
