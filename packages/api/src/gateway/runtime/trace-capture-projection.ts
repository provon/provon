import { normalizeGuardrailEvidenceCapture } from '@provon/guardrails/evidence-capture';
import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';
import type { GatewayObservabilityConfig } from '@provon/gateway/settings/schema';
import type {
  GatewayTraceCaptureConfig,
  GatewayTraceCaptureFilter,
} from '@provon/gateway/telemetry/trace-capture';

/**
 * Anti-corruption projection from the owning settings slices into the generic
 * trace capture runtime config.
 *
 * - `observability.traceCapture` owns the single master `mode` and the generic
 *   diagnostic filters (latency/cost/tokens/status/error category/recovery),
 *   including any operator-configured `decision_action` filter.
 * - Guardrail hit retention is per rule: every enabled rule's decisions force
 *   retention through a rule-scoped `decision_rule` filter (both `trace` and
 *   `finding` destinations need the trace). The supporting-evidence policy
 *   contributes the `failed_response` outcome filter and the model-review span
 *   switch.
 *
 * `off`/`all` keep their engine semantics: the evaluator short-circuits before
 * inspecting filters, so projection always merges the slices into one config
 * and the master mode stays the only global switch.
 */
export function projectGatewayTraceCapture(input: {
  observability?: GatewayObservabilityConfig | null;
  guardrails?: GuardrailConfig | null;
  rules?: readonly GuardrailRule[];
}): GatewayTraceCaptureConfig {
  const persisted = input.observability?.traceCapture;
  const evidence = normalizeGuardrailEvidenceCapture(input.guardrails?.evidenceCapture);

  const filters: GatewayTraceCaptureFilter[] = [...(persisted?.filters ?? [])];

  const enabledRuleIds = (input.rules ?? []).filter((rule) => rule.enabled).map((rule) => rule.id);
  if (enabledRuleIds.length > 0) {
    filters.push({ type: 'decision_rule', ruleIds: enabledRuleIds });
  }
  if (evidence.includeFailed) {
    filters.push({ type: 'failed_response' });
  }

  return {
    mode: persisted?.mode ?? 'filtered',
    filters,
    includeModelReviews: evidence.includeModelReviews,
  };
}
