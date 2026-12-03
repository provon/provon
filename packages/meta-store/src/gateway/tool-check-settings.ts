import type { GatewayDb } from '../db/scopes.js';
import { eq } from 'drizzle-orm';
import { normalizeGuardrailConfig } from '@provon/guardrails/config';
import type { GuardrailConfig, GuardrailRule } from '@provon/guardrails/types';
import { normalizeGatewayPluginConfigs } from '@provon/gateway/settings/plugins';
import { projectGatewaySettings } from '../schema/project-gateway-settings.js';

/** The guardrail policy MCP tool checks need from a project's gateway settings. */
export interface GatewayToolCheckConfig {
  config: GuardrailConfig;
  rules: readonly GuardrailRule[];
}

export interface GatewayToolCheckSettingsStore {
  get(input: { projectId: string }): Promise<GatewayToolCheckConfig>;
}

/**
 * Reads only the rule policy from stored gateway settings.
 *
 * Tool checks never need providers, routing, or the model catalog, so this
 * bypasses full gateway config normalization.
 */
export function createDrizzleGatewayToolCheckSettingsStore(options: {
  db: GatewayDb;
}): GatewayToolCheckSettingsStore {
  return {
    get: (input) => readGatewayToolCheckConfig(options.db, input.projectId),
  };
}

export async function readGatewayToolCheckConfig(
  db: GatewayDb,
  projectId: string,
): Promise<GatewayToolCheckConfig> {
  const row = await db
    .select({ configJson: projectGatewaySettings.configJson })
    .from(projectGatewaySettings)
    .where(eq(projectGatewaySettings.projectId, projectId))
    .limit(1)
    .then((rows) => rows[0]);
  const config = row?.configJson;
  if (!config) return { config: { mode: 'off' }, rules: [] };
  return {
    config: normalizeGuardrailConfig(config.guardrails),
    rules: normalizeGatewayPluginConfigs(config.plugins),
  };
}
