import { eq } from 'drizzle-orm';
import type { McpGatewaySettings } from '@provon/mcp/gateway-settings';
import { defaultMcpGatewaySettings } from '@provon/mcp/gateway-settings';
import type { McpDb } from '../db/scopes.js';
import { projectMcpGatewaySettings } from '../schema/project-mcp-gateway-settings.js';

export interface DrizzleMcpGatewaySettingsStoreOptions {
  db: McpDb;
  now?: () => number;
}

/**
 * Persistence for the project-level MCP tool gateway master switch.
 *
 * The row is created lazily on the first write and read projects default to on
 * (no row). The data plane reads {@link getSettings} on every call and applies
 * the default-on projection itself, so a missing row is never written just by
 * reading.
 */
export class DrizzleMcpGatewaySettingsStore {
  private readonly now: () => number;

  constructor(
    private readonly db: McpDb,
    now: () => number = Date.now,
  ) {
    this.now = now;
  }

  /** The persisted row, or null when the project has never toggled the switch. */
  async getSettings(projectId: string): Promise<McpGatewaySettings | null> {
    const row = await this.db
      .select()
      .from(projectMcpGatewaySettings)
      .where(eq(projectMcpGatewaySettings.projectId, projectId))
      .limit(1)
      .then((rows) => rows[0]);
    return row ? settingsFromRow(row) : null;
  }

  /**
   * Set the project-wide switch, creating the row on first write. A later
   * pause/resume only flips `enabled` and bumps `updatedAt`; the per-server and
   * per-credential axes are left untouched.
   */
  async setEnabled(projectId: string, enabled: boolean): Promise<McpGatewaySettings> {
    const now = this.now();
    await this.db
      .insert(projectMcpGatewaySettings)
      .values({
        projectId,
        enabled,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: projectMcpGatewaySettings.projectId,
        set: { enabled, updatedAt: now },
      });
    const row = await this.db
      .select()
      .from(projectMcpGatewaySettings)
      .where(eq(projectMcpGatewaySettings.projectId, projectId))
      .limit(1)
      .then((rows) => rows[0]);
    if (!row) throw new Error('MCP gateway settings were not saved.');
    return settingsFromRow(row);
  }
}

type McpGatewaySettingsRow = typeof projectMcpGatewaySettings.$inferSelect;

function settingsFromRow(row: McpGatewaySettingsRow): McpGatewaySettings {
  return {
    projectId: row.projectId,
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function createDrizzleMcpGatewaySettingsStore(
  options: DrizzleMcpGatewaySettingsStoreOptions,
): DrizzleMcpGatewaySettingsStore {
  return new DrizzleMcpGatewaySettingsStore(options.db, options.now);
}

/** Apply the default-on projection when no settings row exists. */
export function resolveMcpGatewaySettings(
  projectId: string,
  settings: McpGatewaySettings | null,
  now: number = Date.now(),
): McpGatewaySettings {
  return settings ?? defaultMcpGatewaySettings(projectId, now);
}
