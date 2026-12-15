import type { GatewayDb } from '../db/scopes.js';
import { eq } from 'drizzle-orm';
import { projectGatewaySettings } from '../schema/project-gateway-settings.js';

/**
 * Raw gateway settings projection for MCP tool checks.
 *
 * The store only reads the persisted `config_json` verbatim; guardrail
 * configuration/rule normalization belongs to the API mapping layer
 * (`@provon/api/mcp/tool-check-settings`), so this package must not import
 * `@provon/guardrails`. A missing row resolves to `null`; the API projection
 * decides the protection-off default.
 */
export interface GatewayToolCheckSettingsStore {
  get(input: { projectId: string }): Promise<Record<string, unknown> | null>;
}

export function createDrizzleGatewayToolCheckSettingsStore(options: {
  db: GatewayDb;
}): GatewayToolCheckSettingsStore {
  return {
    get: (input) => readGatewayToolCheckSettings(options.db, input.projectId),
  };
}

export async function readGatewayToolCheckSettings(
  db: GatewayDb,
  projectId: string,
): Promise<Record<string, unknown> | null> {
  const row = await db
    .select({ configJson: projectGatewaySettings.configJson })
    .from(projectGatewaySettings)
    .where(eq(projectGatewaySettings.projectId, projectId))
    .limit(1)
    .then((rows) => rows[0]);
  return row?.configJson ?? null;
}
