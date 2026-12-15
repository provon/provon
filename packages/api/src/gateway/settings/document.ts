import {
  normalizeGatewayConfig,
  type GatewayIntegrationConfig,
} from '@provon/gateway/settings/schema';
import type { GatewayProviderManifestRegistry } from '@provon/gateway/providers/manifest-registry';
import { normalizeGuardrailConfig, normalizeGuardrailRules } from '@provon/guardrails/config';
import type { GuardrailConfig } from '@provon/guardrails/types';
import type { GatewayObservabilitySettings } from '@provon/gateway/telemetry/types';

/**
 * The composite gateway settings document: the gateway-owned slice composed
 * with the guardrails capability slice in one JSON object. This is the same
 * historical document stored in `project_gateway_settings.config_json` and
 * served by the Workbench; gateway itself only owns
 * {@link GatewayIntegrationConfig} and never imports guardrails.
 *
 * This module is the use-case/assembly mapping layer: it joins the gateway and
 * capability slices and normalizes the composite at the API write boundary and
 * the runtime read boundary. The persistence adapter (`@provon/meta-store`)
 * only stores and returns the raw `config_json`; it does not know about the
 * guardrails slice.
 *
 * `guardrails` is optional on the untrusted/partial input type; normalization
 * always materializes it with the safe default (`mode: 'enforce'`).
 */
export interface GatewaySettingsDocument extends GatewayIntegrationConfig {
  guardrails?: GuardrailConfig;
}

/** The normalized document: {@link normalizeGatewaySettingsDocument} always materializes the guardrails slice. */
export interface NormalizedGatewaySettingsDocument extends GatewaySettingsDocument {
  guardrails: GuardrailConfig;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Normalizes the composite document at every boundary that writes or reads it:
 * the gateway slice uses gateway normalization, while the guardrail config and
 * rule list use guardrails-owned normalization (including rule validation).
 * It is intentionally free of drizzle and HTTP imports.
 */
export function normalizeGatewaySettingsDocument(
  value: unknown,
  providerRegistry?: GatewayProviderManifestRegistry,
): NormalizedGatewaySettingsDocument {
  const gateway = normalizeGatewayConfig(value, providerRegistry);
  const record = isRecord(value) ? value : {};
  const rules = normalizeGuardrailRules(record.plugins);
  return {
    ...gateway,
    guardrails: normalizeGuardrailConfig(record.guardrails),
    ...(rules.length > 0 ? { plugins: rules } : {}),
  };
}

/**
 * The runtime observability view published into plugin state. Gateway owns the
 * trace-capture slice; the API composition adds the guardrail config the
 * guardrail plugins read.
 */
export type ComposedGatewayObservabilitySettings = GatewayObservabilitySettings & {
  guardrails?: GuardrailConfig;
};
