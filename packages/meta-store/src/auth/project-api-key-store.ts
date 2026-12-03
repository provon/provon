import type { AuthDb } from '../db/scopes.js';

import { and, asc, eq, isNull } from 'drizzle-orm';
import { apiKeys, projects, users } from '../schema/tenancy.js';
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
  projectId: string,
): Promise<ProjectApiKeyWithCreator[]> {
  const rows = await db
    .select({
      id: apiKeys.id,
      organizationId: apiKeys.orgId,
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
    .where(projectApiKeyPredicate(projectId))
    .orderBy(asc(apiKeys.createdAt));

  return rows.map((row) => ({
    id: row.id,
    organizationId: row.organizationId,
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
  const project = await db.query.projects.findFirst({
    columns: { id: true, orgId: true },
    where: and(eq(projects.id, input.projectId), isNull(projects.deletedAt)),
  });
  if (!project) throw new Error('Project not found');

  const now = Date.now();
  const id = createProjectApiKeyId();
  const material = await createProjectApiKeyMaterial();
  const capabilities = normalizeProjectApiKeyCapabilities(input.capabilities);
  const name = normalizeProjectApiKeyName(input.name);

  await db.insert(apiKeys).values({
    id,
    orgId: project.orgId,
    projectId: input.projectId,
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
    organizationId: project.orgId,
    projectId: input.projectId,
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
    .where(projectApiKeyPredicate(input.projectId, input.keyId));

  const apiKey = await selectProjectApiKey(db, input.projectId, input.keyId);
  if (!apiKey) throw new Error('API key not found');
  return apiKey;
}

async function revokeProjectApiKey(db: AuthDb, input: RevokeProjectApiKeyInput): Promise<void> {
  await db
    .update(apiKeys)
    .set({ revokedAt: Date.now() })
    .where(projectApiKeyPredicate(input.projectId, input.keyId));
}

function projectApiKeyPredicate(projectId: string, keyId?: string) {
  return and(
    keyId ? eq(apiKeys.id, keyId) : undefined,
    eq(apiKeys.projectId, projectId),
    isNull(apiKeys.revokedAt),
  );
}

async function selectProjectApiKey(
  db: AuthDb,
  projectId: string,
  keyId: string,
): Promise<ProjectApiKeyRecord | null> {
  const row = await db
    .select({
      id: apiKeys.id,
      organizationId: apiKeys.orgId,
      projectId: apiKeys.projectId,
      capabilities: apiKeys.capabilities,
      maskedSecretKey: apiKeys.displaySecretKey,
      name: apiKeys.note,
      createdByUserId: apiKeys.createdByUserId,
      createdAt: apiKeys.createdAt,
      lastUsedAt: apiKeys.lastUsedAt,
    })
    .from(apiKeys)
    .where(projectApiKeyPredicate(projectId, keyId))
    .limit(1)
    .get();

  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organizationId,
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
    list: ({ projectId }) => listProjectApiKeys(db, projectId),
    create: (input) => createProjectApiKey(db, input),
    rename: (input) => renameProjectApiKey(db, input),
    revoke: (input) => revokeProjectApiKey(db, input),
  };
}
