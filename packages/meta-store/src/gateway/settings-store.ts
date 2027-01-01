import type { GatewayDb } from '../db/scopes.js';
import { eq } from 'drizzle-orm';
import { type GatewaySettingsRecord } from '@provon/gateway/settings/schema';
import type { GatewaySettingsStore } from '@provon/gateway/settings/store';

import { organizationGatewaySettings } from '../schema/organization-gateway-settings.js';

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
  input: { organizationId: string },
): Promise<GatewaySettingsRecord<RawGatewaySettingsConfig> | null> {
  const row = await selectGatewayRow(db, input.organizationId);
  return row ? rowToGatewaySettings(row) : null;
}

export async function getCachedGatewaySettings(
  db: GatewayDb,
  input: { organizationId: string },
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
  input: { organizationId: string },
): Promise<string | null> {
  const row = await db
    .select({ encryptedSecret: organizationGatewaySettings.encryptedSecret })
    .from(organizationGatewaySettings)
    .where(eq(organizationGatewaySettings.orgId, input.organizationId))
    .limit(1)
    .then((rows) => rows[0]);
  return row?.encryptedSecret ?? null;
}

export async function upsertGatewaySettings(
  db: GatewayDb,
  input: {
    organizationId: string;
    enabled: boolean;
    config: RawGatewaySettingsConfig;
    encryptedSecret: string | null | undefined;
  },
): Promise<GatewaySettingsRecord<RawGatewaySettingsConfig>> {
  const now = Date.now();
  const existing = await db
    .select({
      encryptedSecret: organizationGatewaySettings.encryptedSecret,
      createdAt: organizationGatewaySettings.createdAt,
    })
    .from(organizationGatewaySettings)
    .where(eq(organizationGatewaySettings.orgId, input.organizationId))
    .limit(1)
    .then((rows) => rows[0]);

  const values = {
    orgId: input.organizationId,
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
      .update(organizationGatewaySettings)
      .set({
        enabled: values.enabled,
        configJson: values.configJson,
        encryptedSecret: values.encryptedSecret,
        updatedAt: now,
      })
      .where(eq(organizationGatewaySettings.orgId, input.organizationId));
  } else {
    await db.insert(organizationGatewaySettings).values(values);
  }

  const row = await selectGatewayRow(db, input.organizationId);
  if (!row) throw new Error('Gateway settings were not saved');
  return rowToGatewaySettings(row);
}

export async function deleteGatewaySettings(
  db: GatewayDb,
  input: { organizationId: string },
): Promise<void> {
  await db
    .delete(organizationGatewaySettings)
    .where(eq(organizationGatewaySettings.orgId, input.organizationId));
}

async function selectGatewayRow(db: GatewayDb, organizationId: string) {
  return db
    .select()
    .from(organizationGatewaySettings)
    .where(eq(organizationGatewaySettings.orgId, organizationId))
    .limit(1)
    .then((rows) => rows[0]);
}

function rowToGatewaySettings(
  row: NonNullable<Awaited<ReturnType<typeof selectGatewayRow>>>,
): GatewaySettingsRecord<RawGatewaySettingsConfig> {
  return {
    organizationId: row.orgId,
    enabled: row.enabled,
    config: row.configJson,
    hasSecret: Boolean(row.encryptedSecret),
    configuredProviders: [],
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
