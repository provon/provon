import { normalizeGuardrailEvidenceCapture } from '@provon/guardrails/evidence-capture';
import type { GuardrailConfig } from '@provon/guardrails/types';
import type { GatewayObservabilityConfig } from '@provon/gateway/settings/schema';
import type {
  GatewayTraceCaptureConfig,
  GatewayTraceCaptureFilter,
} from '@provon/gateway/telemetry/trace-capture';

/**
 * Anti-corruption projection from the two owning settings slices into the
 * generic trace capture runtime config.
 *
 * - `observability.traceCapture` owns the single master `mode` and the generic
 *   diagnostic filters (latency/cost/tokens/status/error category/recovery).
 * - `guardrails.evidenceCapture` owns the guardrail evidence policy and is
 *   translated here into the engine's plain `guardrail_action` filter plus the
 *   `failed_response` outcome filter and the model-review span switch.
 *
 * `off`/`all` keep their engine semantics: the evaluator short-circuits before
 * inspecting filters, so projection always merges both slices into one config
 * and the master mode stays the only global switch.
 */
export function projectGatewayTraceCapture(input: {
  observability?: GatewayObservabilityConfig | null;
  guardrails?: GuardrailConfig | null;
}): GatewayTraceCaptureConfig {
  const persisted = input.observability?.traceCapture;
  const evidence = normalizeGuardrailEvidenceCapture(input.guardrails?.evidenceCapture);

  const filters: GatewayTraceCaptureFilter[] = [...(persisted?.filters ?? [])];
  if (evidence.actions.length > 0) {
    filters.push({ type: 'guardrail_action', actions: [...evidence.actions] });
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
