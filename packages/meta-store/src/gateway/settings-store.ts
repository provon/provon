import type { GatewayDb } from '../db/scopes.js';
import { eq } from 'drizzle-orm';
import {
  normalizeGatewayConfig,
  type GatewaySettingsRecord,
} from '@provon/gateway/settings/schema';
import { GatewayProviderManifestRegistry } from '@provon/gateway/providers/manifest-registry';
import type { GatewaySettingsStore } from '@provon/gateway/settings/store';

import { projectGatewaySettings } from '../schema/project-gateway-settings.js';

export interface DrizzleGatewaySettingsStoreOptions {
  db: GatewayDb;
  providerRegistry?: GatewayProviderManifestRegistry;
}

export function createDrizzleGatewaySettingsStore({
  db,
  providerRegistry,
}: DrizzleGatewaySettingsStoreOptions): GatewaySettingsStore {
  return {
    get: (input) => getGatewaySettings(db, input, providerRegistry),
    getEncryptedSecret: (input) => getGatewayEncryptedSecret(db, input),
    upsert: (input) => upsertGatewaySettings(db, input, providerRegistry),
    delete: (input) => deleteGatewaySettings(db, input),
  };
}

export async function getGatewaySettings(
  db: GatewayDb,
  input: { projectId: string },
  providerRegistry?: GatewayProviderManifestRegistry,
): Promise<GatewaySettingsRecord | null> {
  const row = await selectGatewayRow(db, input.projectId);
  return row ? rowToGatewaySettings(row, providerRegistry) : null;
}

export async function getCachedGatewaySettings(
  db: GatewayDb,
  input: { projectId: string },
  options: {
    nowMs: number;
    ttlMs: number;
    providerRegistry?: GatewayProviderManifestRegistry;
  },
): Promise<GatewaySettingsRecord | null> {
  return getGatewaySettings(db, input, options.providerRegistry);
}

export async function getGatewayEncryptedSecret(
  db: GatewayDb,
  input: { projectId: string },
): Promise<string | null> {
  const row = await db
    .select({ encryptedSecret: projectGatewaySettings.encryptedSecret })
    .from(projectGatewaySettings)
    .where(eq(projectGatewaySettings.projectId, input.projectId))
    .limit(1)
    .then((rows) => rows[0]);
  return row?.encryptedSecret ?? null;
}

export async function upsertGatewaySettings(
  db: GatewayDb,
  input: {
    projectId: string;
    enabled: boolean;
    config: GatewaySettingsRecord['config'];
    encryptedSecret: string | null | undefined;
  },
  providerRegistry?: GatewayProviderManifestRegistry,
): Promise<GatewaySettingsRecord> {
  const now = Date.now();
  const existing = await db
    .select({
      encryptedSecret: projectGatewaySettings.encryptedSecret,
      createdAt: projectGatewaySettings.createdAt,
    })
    .from(projectGatewaySettings)
    .where(eq(projectGatewaySettings.projectId, input.projectId))
    .limit(1)
    .then((rows) => rows[0]);

  const values = {
    projectId: input.projectId,
    enabled: input.enabled,
    configJson: normalizeGatewayConfig(input.config, providerRegistry) as unknown as Record<
      string,
      unknown
    >,
    encryptedSecret:
      input.encryptedSecret === undefined
        ? (existing?.encryptedSecret ?? null)
        : input.encryptedSecret,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  if (existing) {
    await db
      .update(projectGatewaySettings)
      .set({
        enabled: values.enabled,
        configJson: values.configJson,
        encryptedSecret: values.encryptedSecret,
        updatedAt: now,
      })
      .where(eq(projectGatewaySettings.projectId, input.projectId));
  } else {
    await db.insert(projectGatewaySettings).values(values);
  }

  const row = await selectGatewayRow(db, input.projectId);
  if (!row) throw new Error('Gateway settings were not saved');
  return rowToGatewaySettings(row, providerRegistry);
}

export async function deleteGatewaySettings(
  db: GatewayDb,
  input: { projectId: string },
): Promise<void> {
  await db
    .delete(projectGatewaySettings)
    .where(eq(projectGatewaySettings.projectId, input.projectId));
}

async function selectGatewayRow(db: GatewayDb, projectId: string) {
  return db
    .select()
    .from(projectGatewaySettings)
    .where(eq(projectGatewaySettings.projectId, projectId))
    .limit(1)
    .then((rows) => rows[0]);
}

function rowToGatewaySettings(
  row: NonNullable<Awaited<ReturnType<typeof selectGatewayRow>>>,
  providerRegistry?: GatewayProviderManifestRegistry,
): GatewaySettingsRecord {
  return {
    projectId: row.projectId,
    enabled: row.enabled,
    config: normalizeGatewayConfig(row.configJson, providerRegistry),
    hasSecret: Boolean(row.encryptedSecret),
    configuredProviders: [],
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
