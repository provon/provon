import {
  normalizeGatewayConfig,
  type GatewayIntegrationConfig,
} from '@provon/gateway/settings/schema';
import type { GatewayProviderManifestRegistry } from '@provon/gateway/providers/manifest-registry';
import type { GuardrailConfig } from '@provon/guardrails/types';
import type { GatewayObservabilitySettings } from '@provon/gateway/telemetry/types';

/**
 * The persisted gateway settings document: the gateway-owned slice only
 * (`project_gateway_settings.config_json`). Guardrail enforcement config and
 * rule lists live in the unified `rules` / `rule_family_settings` tables and
 * are never read from or written back to this document.
 *
 * The legacy generic `plugins` slot carried the guardrail rule list; it is
 * dropped at this boundary so old composite bytes are not served or
 * re-persisted.
 */
export type GatewaySettingsDocument = Omit<GatewayIntegrationConfig, 'plugins'>;

/**
 * Normalizes the persisted gateway slice at every boundary that writes or
 * reads it. It is intentionally free of drizzle and HTTP imports.
 */
export function normalizeGatewaySettingsDocument(
  value: unknown,
  providerRegistry?: GatewayProviderManifestRegistry,
): GatewaySettingsDocument {
  const normalized = normalizeGatewayConfig(value, providerRegistry);
  const { plugins: _plugins, ...gatewaySlice } = normalized;
  return gatewaySlice;
}

/**
 * Runtime composition of the persisted gateway slice with the enforcement
 * config projected from the unified rule store. The project resolver fills
 * `guardrails`; it never comes from `config_json`.
 */
export interface ComposedGatewaySettingsDocument extends GatewaySettingsDocument {
  guardrails: GuardrailConfig;
}

/**
 * The runtime observability view published into plugin state. Gateway owns the
 * trace-capture slice; the API composition adds the guardrail config the
 * guardrail plugins read.
 */
export type ComposedGatewayObservabilitySettings = GatewayObservabilitySettings & {
  guardrails?: GuardrailConfig;
};
