/**
 * Derives the compact gateway status shown in the workspace sidebar footer card.
 *
 * The card is a connection-status card, not a monitoring dashboard: Provon
 * exposes no live health, latency, or spend signal, only config-derived
 * readiness. Everything here comes from the lightweight gateway settings record
 * so the shared layout can load it on every project page without pulling the
 * heavier capability matrix.
 */
export type GatewayStatusLevel = 'live' | 'paused' | 'attention' | 'setup';

export interface GatewayStatusSummary {
  level: GatewayStatusLevel;
  providerCount: number;
  /** OpenAI-compatible base URL for this gateway, offered as a copy affordance. */
  baseUrl: string;
}

export interface GatewayStatusSettingsInput {
  enabled: boolean;
  configuredProviders: string[];
  lastError: string | null;
}

export function deriveGatewayStatus(
  settings: GatewayStatusSettingsInput | null,
  baseUrl: string,
): GatewayStatusSummary {
  const providerCount = settings?.configuredProviders.length ?? 0;
  const level: GatewayStatusLevel =
    !settings || providerCount === 0
      ? 'setup'
      : !settings.enabled
        ? 'paused'
        : settings.lastError
          ? 'attention'
          : 'live';
  return { level, providerCount, baseUrl };
}
