import type { ApiKeyCapability } from '@provon/auth/credentials/api-key-capabilities';
import type { Version7Options } from 'uuid';
import { createPrefixedAuthId } from '../identity/uuid-v7.js';

/** Row-record id prefix for project API keys (a separate namespace from the plaintext `sk_provon_` prefix). */
export const PROJECT_API_KEY_ID_PREFIX = 'auak';

/** Mint the project API key row-record id: `auak` prefix + UUIDv7 body; plaintext keys are issued by the credential-material module. */
export function createProjectApiKeyId(options?: Version7Options): string {
  return createPrefixedAuthId(PROJECT_API_KEY_ID_PREFIX, options);
}

export interface ProjectApiKeyRecord {
  id: string;
  organizationId: string;
  projectId: string;
  capabilities: readonly ApiKeyCapability[];
  maskedSecretKey: string;
  name: string | null;
  createdByUserId: string | null;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface CreatedProjectApiKey extends ProjectApiKeyRecord {
  secretKey: string;
}

export interface ProjectApiKeyWithCreator extends ProjectApiKeyRecord {
  createdBy: {
    userId: string;
    email: string;
    name: string | null;
  } | null;
}

export interface CreateProjectApiKeyInput {
  projectId: string;
  createdByUserId?: string | null;
  name?: string | null;
  capabilities?: readonly ApiKeyCapability[];
}

export interface RenameProjectApiKeyInput {
  projectId: string;
  keyId: string;
  name?: string | null;
}

export interface RevokeProjectApiKeyInput {
  projectId: string;
  keyId: string;
}

export interface ProjectApiKeyStore {
  list(input: { projectId: string }): Promise<ProjectApiKeyWithCreator[]>;
  create(input: CreateProjectApiKeyInput): Promise<CreatedProjectApiKey>;
  rename(input: RenameProjectApiKeyInput): Promise<ProjectApiKeyRecord>;
  revoke(input: RevokeProjectApiKeyInput): Promise<void>;
}
