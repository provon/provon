import type { GatewayDb } from '../db/scopes.js';
import { eq } from 'drizzle-orm';
import { type GatewaySettingsRecord } from '@provon/gateway/settings/schema';
import type { GatewaySettingsStore } from '@provon/gateway/settings/store';

import { projectGatewaySettings } from '../schema/project-gateway-settings.js';

/**
 * Raw persisted gateway settings document. The column stores the composite
 * gateway + capability (for example guardrails) JSON; this adapter persists and
 * returns it verbatim. Composition and normalization belong to the API
 * use-case/assembly mapping layer (`@provon/api/gateway/settings/document`),
 * so meta-store must not import guardrails or normalize the document.
 */
export type RawGatewaySettingsConfig = Record<string, unknown>;

export interface DrizzleGatewaySettingsStoreOptions {
  db: GatewayDb;
}

export function createDrizzleGatewaySettingsStore({
  db,
}: DrizzleGatewaySettingsStoreOptions): GatewaySettingsStore<RawGatewaySettingsConfig> {
  return {
    get: (input) => getGatewaySettings(db, input),
    getEncryptedSecret: (input) => getGatewayEncryptedSecret(db, input),
    upsert: (input) => upsertGatewaySettings(db, input),
    delete: (input) => deleteGatewaySettings(db, input),
  };
}

export async function getGatewaySettings(
  db: GatewayDb,
  input: { projectId: string },
): Promise<GatewaySettingsRecord<RawGatewaySettingsConfig> | null> {
  const row = await selectGatewayRow(db, input.projectId);
  return row ? rowToGatewaySettings(row) : null;
}

export async function getCachedGatewaySettings(
  db: GatewayDb,
  input: { projectId: string },
  _options: {
    nowMs?: number;
    ttlMs?: number;
  } = {},
): Promise<GatewaySettingsRecord<RawGatewaySettingsConfig> | null> {
  // The runtime resolver owns the short-TTL cache scope; this lookup always
  // reads the current row. The options are accepted for call-site symmetry.
  return getGatewaySettings(db, input);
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
    config: RawGatewaySettingsConfig;
    encryptedSecret: string | null | undefined;
  },
): Promise<GatewaySettingsRecord<RawGatewaySettingsConfig>> {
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
    configJson: input.config,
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
  return rowToGatewaySettings(row);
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
): GatewaySettingsRecord<RawGatewaySettingsConfig> {
  return {
    projectId: row.projectId,
    enabled: row.enabled,
    config: row.configJson,
    hasSecret: Boolean(row.encryptedSecret),
    configuredProviders: [],
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
