import { and, eq } from 'drizzle-orm';
import type { ConnectorsDb } from '../db/scopes.js';
import type {
  ProjectConnectorCredential,
  ProjectConnectorRecord,
  ProjectConnectorSecretSwapInput,
  ProjectConnectorSetEnabledInput,
  ProjectConnectorsStore,
  ProjectConnectorStatus,
  ProjectConnectorUpsertInput,
} from './types.js';

import { projectConnectors } from '../schema/connectors.js';

export async function listProjectConnectors(
  db: ConnectorsDb,
  input: { projectId: string },
): Promise<ProjectConnectorRecord[]> {
  const rows = await db
    .select()
    .from(projectConnectors)
    .where(eq(projectConnectors.projectId, input.projectId));

  return rows.map(rowToRecord);
}

export async function upsertProjectConnector(
  db: ConnectorsDb,
  input: ProjectConnectorUpsertInput,
): Promise<ProjectConnectorRecord> {
  const now = Date.now();
  const existing = await db
    .select({
      encryptedSecret: projectConnectors.encryptedSecret,
      createdAt: projectConnectors.createdAt,
    })
    .from(projectConnectors)
    .where(
      and(eq(projectConnectors.projectId, input.projectId), eq(projectConnectors.kind, input.kind)),
    )
    .limit(1)
    .then((rows) => rows[0]);

  const encryptedSecret =
    input.encryptedSecret === undefined
      ? (existing?.encryptedSecret ?? null)
      : input.encryptedSecret;
  const values = {
    projectId: input.projectId,
    kind: input.kind,
    enabled: input.enabled,
    status: 'configured' satisfies ProjectConnectorStatus,
    configJson: input.config,
    encryptedSecret,
    lastError: null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  if (existing) {
    await db
      .update(projectConnectors)
      .set(values)
      .where(
        and(
          eq(projectConnectors.projectId, input.projectId),
          eq(projectConnectors.kind, input.kind),
        ),
      );
  } else {
    await db.insert(projectConnectors).values(values);
  }

  const row = await db
    .select()
    .from(projectConnectors)
    .where(
      and(eq(projectConnectors.projectId, input.projectId), eq(projectConnectors.kind, input.kind)),
    )
    .limit(1)
    .then((rows) => rows[0]);

  if (!row) throw new Error('Project integration was not saved');
  return rowToRecord(row);
}

export async function setProjectConnectorEnabled(
  db: ConnectorsDb,
  input: ProjectConnectorSetEnabledInput,
): Promise<ProjectConnectorRecord | null> {
  const rows = await db
    .update(projectConnectors)
    .set({ enabled: input.enabled, updatedAt: Date.now() })
    .where(
      and(eq(projectConnectors.projectId, input.projectId), eq(projectConnectors.kind, input.kind)),
    )
    .returning();

  const row = rows[0];
  return row ? rowToRecord(row) : null;
}

export async function deleteProjectConnector(
  db: ConnectorsDb,
  input: { projectId: string; kind: string },
): Promise<void> {
  await db
    .delete(projectConnectors)
    .where(
      and(eq(projectConnectors.projectId, input.projectId), eq(projectConnectors.kind, input.kind)),
    );
}

export async function getProjectConnectorCredential(
  db: ConnectorsDb,
  input: { projectId: string; kind: string },
): Promise<ProjectConnectorCredential | null> {
  const row = await db
    .select()
    .from(projectConnectors)
    .where(
      and(eq(projectConnectors.projectId, input.projectId), eq(projectConnectors.kind, input.kind)),
    )
    .limit(1)
    .then((rows) => rows[0]);

  if (!row) return null;
  return {
    projectId: input.projectId,
    kind: input.kind,
    enabled: row.enabled,
    config: row.configJson,
    encryptedSecret: row.encryptedSecret,
  };
}

export async function compareAndSwapProjectConnectorSecret(
  db: ConnectorsDb,
  input: ProjectConnectorSecretSwapInput,
): Promise<boolean> {
  const rows = await db
    .update(projectConnectors)
    .set({
      encryptedSecret: input.encryptedSecret,
      status: 'configured',
      lastError: null,
      updatedAt: input.updatedAt,
    })
    .where(
      and(
        eq(projectConnectors.projectId, input.projectId),
        eq(projectConnectors.kind, input.kind),
        eq(projectConnectors.encryptedSecret, input.expectedEncryptedSecret),
      ),
    )
    .returning({ kind: projectConnectors.kind });
  return rows.length === 1;
}

export interface DrizzleProjectConnectorsStoreOptions {
  db: ConnectorsDb;
}

export function createDrizzleProjectConnectorsStore({
  db,
}: DrizzleProjectConnectorsStoreOptions): ProjectConnectorsStore {
  return {
    list: (input) => listProjectConnectors(db, input),
    upsert: (input) => upsertProjectConnector(db, input),
    setEnabled: (input) => setProjectConnectorEnabled(db, input),
    delete: (input) => deleteProjectConnector(db, input),
    getCredential: (input) => getProjectConnectorCredential(db, input),
    compareAndSwapSecret: (input) => compareAndSwapProjectConnectorSecret(db, input),
  };
}

function rowToRecord(row: typeof projectConnectors.$inferSelect): ProjectConnectorRecord {
  return {
    projectId: row.projectId,
    kind: row.kind,
    enabled: row.enabled,
    status: normalizeStatus(row.status),
    config: row.configJson,
    hasSecret: Boolean(row.encryptedSecret),
    lastSyncAt: row.lastSyncAt,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function normalizeStatus(status: string): ProjectConnectorStatus {
  if (status === 'not_configured' || status === 'configured' || status === 'error') return status;
  throw new Error(`Invalid connector status: ${status}`);
}
