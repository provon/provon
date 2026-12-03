import { assertGuardrailConfig } from '@provon/guardrails/validation';
import { isRecord } from '../http/json.js';

/** One guardrail rule configured for a project's gateway. */
export interface GatewayPluginConfig {
  id: string;
  enabled: boolean;
  priority?: number;
  config?: Record<string, unknown>;
}

/**
 * Normalizes the stored guardrail rule list.
 *
 * Kept apart from `settings/schema.ts` so readers that only need rule policy
 * (for example MCP tool checks) do not load the provider manifest catalog.
 */
export function normalizeGatewayPluginConfigs(value: unknown): GatewayPluginConfig[] {
  const configs = Array.isArray(value) ? value : [];
  const byId = new Map<string, GatewayPluginConfig>();
  for (const raw of configs) {
    if (!isRecord(raw)) continue;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!id) continue;
    const priority = clampInteger(raw.priority, 0, 1_000_000);
    const config = isRecord(raw.config) ? raw.config : null;
    if (raw.enabled !== false) assertGuardrailConfig(id, config ?? undefined);
    byId.set(id, {
      id,
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
      ...(priority !== null ? { priority } : {}),
      ...(config ? { config } : {}),
    });
  }
  return [...byId.values()];
}

function clampInteger(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  if (value < min || value > max) return null;
  return value;
}
