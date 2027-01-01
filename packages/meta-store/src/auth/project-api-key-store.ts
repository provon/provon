import type { AuthDb } from '../db/scopes.js';

import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { apiKeys, organizations, projects, users } from '../schema/tenancy.js';
import type { ApiKeyScope } from '@provon/auth/credentials/api-key';
import {
  createProjectApiKeyId,
  type CreateProjectApiKeyInput,
  type CreatedProjectApiKey,
  type ProjectApiKeyRecord,
  type ProjectApiKeyStore,
  type ProjectApiKeyWithCreator,
  type RenameProjectApiKeyInput,
  type RevokeProjectApiKeyInput,
} from '@provon/auth/credentials/project-api-key-store';
import {
  createProjectApiKeyMaterial,
  normalizeProjectApiKeyName,
} from '@provon/auth/credentials/project-api-key-material';
import { normalizeProjectApiKeyCapabilities } from './api-key-capabilities.js';

async function listProjectApiKeys(
  db: AuthDb,
  organizationId: string,
): Promise<ProjectApiKeyWithCreator[]> {
  const rows = await db
    .select({
      id: apiKeys.id,
      organizationId: apiKeys.orgId,
      scope: apiKeys.scope,
      projectId: apiKeys.projectId,
      capabilities: apiKeys.capabilities,
      maskedSecretKey: apiKeys.displaySecretKey,
      name: apiKeys.note,
      createdByUserId: apiKeys.createdByUserId,
      createdAt: apiKeys.createdAt,
      lastUsedAt: apiKeys.lastUsedAt,
      creatorId: users.id,
      creatorEmail: users.email,
      creatorName: users.name,
    })
    .from(apiKeys)
    .leftJoin(users, eq(users.id, apiKeys.createdByUserId))
    .where(apiKeyPredicate(organizationId))
    .orderBy(asc(apiKeys.createdAt));

  return rows.map((row) => ({
    id: row.id,
    organizationId: row.organizationId,
    scope: row.scope,
    projectId: row.projectId,
    capabilities: normalizeProjectApiKeyCapabilities(row.capabilities),
    maskedSecretKey: row.maskedSecretKey,
    name: row.name,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    createdBy:
      row.creatorId && row.creatorEmail
        ? {
            userId: row.creatorId,
            email: row.creatorEmail,
            name: row.creatorName,
          }
        : null,
  }));
}

async function createProjectApiKey(
  db: AuthDb,
  input: CreateProjectApiKeyInput,
): Promise<CreatedProjectApiKey> {
  const organization = await db.query.organizations.findFirst({
    columns: { id: true },
    where: and(eq(organizations.id, input.organizationId), isNull(organizations.deletedAt)),
  });
  if (!organization) throw new Error('Organization not found');

  const scope: ApiKeyScope = input.scope ?? 'org';
  let projectId: string | null = null;
  if (scope === 'project') {
    if (!input.projectId) throw new Error('Project-scoped API keys require a projectId');
    const project = await db.query.projects.findFirst({
      columns: { id: true },
      where: and(
        eq(projects.id, input.projectId),
        eq(projects.orgId, input.organizationId),
        isNull(projects.deletedAt),
      ),
    });
    if (!project) throw new Error('Project not found in organization');
    projectId = input.projectId;
  }

  const now = Date.now();
  const id = createProjectApiKeyId();
  const material = await createProjectApiKeyMaterial();
  const capabilities = normalizeProjectApiKeyCapabilities(input.capabilities);
  const name = normalizeProjectApiKeyName(input.name);

  await db.insert(apiKeys).values({
    id,
    orgId: input.organizationId,
    scope,
    projectId,
    capabilities: [...capabilities],
    hashedSecretKey: material.secretKeyHash,
    displaySecretKey: material.maskedSecretKey,
    note: name,
    createdByUserId: input.createdByUserId ?? null,
    createdAt: now,
    lastUsedAt: null,
    revokedAt: null,
  });

  return {
    id,
    organizationId: input.organizationId,
    scope,
    projectId,
    capabilities,
    maskedSecretKey: material.maskedSecretKey,
    name,
    secretKey: material.secretKey,
    createdByUserId: input.createdByUserId ?? null,
    createdAt: now,
    lastUsedAt: null,
  };
}

async function renameProjectApiKey(
  db: AuthDb,
  input: RenameProjectApiKeyInput,
): Promise<ProjectApiKeyRecord> {
  await db
    .update(apiKeys)
    .set({ note: normalizeProjectApiKeyName(input.name) })
    .where(apiKeyPredicate(input.organizationId, input.keyId));

  const apiKey = await selectProjectApiKey(db, input.organizationId, input.keyId);
  if (!apiKey) throw new Error('API key not found');
  return apiKey;
}

async function revokeProjectApiKey(db: AuthDb, input: RevokeProjectApiKeyInput): Promise<void> {
  await db
    .update(apiKeys)
    .set({ revokedAt: Date.now() })
    .where(apiKeyPredicate(input.organizationId, input.keyId));
}

function apiKeyPredicate(organizationId: string, keyId?: string) {
  return and(
    keyId ? eq(apiKeys.id, keyId) : undefined,
    eq(apiKeys.orgId, organizationId),
    isNull(apiKeys.revokedAt),
  );
}

async function selectProjectApiKey(
  db: AuthDb,
  organizationId: string,
  keyId: string,
): Promise<ProjectApiKeyRecord | null> {
  const row = await db
    .select({
      id: apiKeys.id,
      organizationId: apiKeys.orgId,
      scope: apiKeys.scope,
      projectId: apiKeys.projectId,
      capabilities: apiKeys.capabilities,
      maskedSecretKey: apiKeys.displaySecretKey,
      name: apiKeys.note,
      createdByUserId: apiKeys.createdByUserId,
      createdAt: apiKeys.createdAt,
      lastUsedAt: apiKeys.lastUsedAt,
    })
    .from(apiKeys)
    .where(apiKeyPredicate(organizationId, keyId))
    .limit(1)
    .get();

  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organizationId,
    scope: row.scope,
    projectId: row.projectId,
    capabilities: normalizeProjectApiKeyCapabilities(row.capabilities),
    maskedSecretKey: row.maskedSecretKey,
    name: row.name,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
  };
}

export function createDrizzleProjectApiKeyStore(db: AuthDb): ProjectApiKeyStore {
  return {
    list: ({ organizationId }) => listProjectApiKeys(db, organizationId),
    create: (input) => createProjectApiKey(db, input),
    rename: (input) => renameProjectApiKey(db, input),
    revoke: (input) => revokeProjectApiKey(db, input),
    async listDeviceAgentConnections(organizationId) {
      const rows = await db
        .select({
          id: apiKeys.id,
          connections: apiKeys.deviceAgentConnections,
          lastUsedAt: apiKeys.lastUsedAt,
        })
        .from(apiKeys)
        .where(
          and(
            apiKeyPredicate(organizationId),
            eq(apiKeys.scope, 'org'),
            isNotNull(apiKeys.deviceAgentConnections),
          ),
        )
        .orderBy(asc(apiKeys.createdAt), asc(apiKeys.id));
      return rows.flatMap(({ id, connections, lastUsedAt }) =>
        connections ? [{ ...connections, id, lastUsedAt }] : [],
      );
    },
    async revokeAgentDevice({ organizationId, deviceId, runnerCredentialKeyIds }) {
      const deviceConnection = sql`json_extract(${apiKeys.deviceAgentConnections}, '$.deviceId') = ${deviceId}`;
      const runnerCredentials =
        runnerCredentialKeyIds.length > 0
          ? inArray(apiKeys.id, [...new Set(runnerCredentialKeyIds)])
          : sql`false`;
      const rows = await db
        .update(apiKeys)
        .set({ revokedAt: Date.now() })
        .where(
          and(
            apiKeyPredicate(organizationId),
            eq(apiKeys.scope, 'org'),
            or(deviceConnection, runnerCredentials),
          ),
        )
        .returning({ id: apiKeys.id });
      return rows.length > 0 ? { revokedKeyIds: rows.map((row) => row.id) } : null;
    },
    async replaceDeviceAgentConnections({ organizationId, keyId }, connections) {
      const rows = await db
        .update(apiKeys)
        .set({ deviceAgentConnections: connections })
        .where(and(apiKeyPredicate(organizationId, keyId), eq(apiKeys.scope, 'org')))
        .returning({ id: apiKeys.id });
      return rows.length > 0;
    },
  };
}
