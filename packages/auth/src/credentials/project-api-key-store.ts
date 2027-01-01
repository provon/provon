import type { ApiKeyCapability } from '@provon/auth/credentials/api-key-capabilities';
import type { ApiKeyScope } from '@provon/auth/credentials/api-key';
import type { Version7Options } from 'uuid';
import { createPrefixedAuthId } from '../identity/uuid-v7.js';

/** Row-record id prefix for API keys (a separate namespace from the plaintext `sk_provon_` prefix). */
export const PROJECT_API_KEY_ID_PREFIX = 'auak';

/** Mint the API key row-record id: `auak` prefix + UUIDv7 body; plaintext keys are issued by the credential-material module. */
export function createProjectApiKeyId(options?: Version7Options): string {
  return createPrefixedAuthId(PROJECT_API_KEY_ID_PREFIX, options);
}

export interface ProjectApiKeyRecord {
  id: string;
  organizationId: string;
  scope: ApiKeyScope;
  /** Set only for `scope = 'project'` keys. */
  projectId: string | null;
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
  organizationId: string;
  /** Defaults to `org`: the key acts on every project in the organization. */
  scope?: ApiKeyScope;
  /** Required when `scope` is `project`; must belong to the organization. */
  projectId?: string | null;
  createdByUserId?: string | null;
  name?: string | null;
  capabilities?: readonly ApiKeyCapability[];
}

export interface RenameProjectApiKeyInput {
  organizationId: string;
  keyId: string;
  name?: string | null;
}

export interface RevokeProjectApiKeyInput {
  organizationId: string;
  keyId: string;
}

export interface RevokeAgentDeviceInput {
  organizationId: string;
  deviceId: string;
  runnerCredentialKeyIds: readonly string[];
}

export interface RevokedAgentDevice {
  revokedKeyIds: string[];
}

/** Agent installations reported by the device using an organization credential. */
export interface DeviceAgentConnections {
  deviceId: string;
  deviceName: string;
  agents: string[];
}

export interface ConnectedAgentDevice extends DeviceAgentConnections {
  /** Credential key id retained for credential administration and audit. */
  id: string;
  lastUsedAt: number | null;
}

export interface ProjectApiKeyStore {
  list(input: { organizationId: string }): Promise<ProjectApiKeyWithCreator[]>;
  create(input: CreateProjectApiKeyInput): Promise<CreatedProjectApiKey>;
  rename(input: RenameProjectApiKeyInput): Promise<ProjectApiKeyRecord>;
  revoke(input: RevokeProjectApiKeyInput): Promise<void>;
  listDeviceAgentConnections(organizationId: string): Promise<ConnectedAgentDevice[]>;
  revokeAgentDevice(input: RevokeAgentDeviceInput): Promise<RevokedAgentDevice | null>;
  replaceDeviceAgentConnections(
    input: RevokeProjectApiKeyInput,
    connections: DeviceAgentConnections | null,
  ): Promise<boolean>;
}
