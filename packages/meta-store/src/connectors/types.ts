/** Persisted project connections. Supported vendors and configuration rules belong to the API. */
export type ProjectConnectorStatus = 'not_configured' | 'configured' | 'error';

export interface ProjectConnectorRecord {
  projectId: string;
  kind: string;
  enabled: boolean;
  status: ProjectConnectorStatus;
  config: Record<string, unknown>;
  hasSecret: boolean;
  lastSyncAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectConnectorUpsertInput {
  projectId: string;
  kind: string;
  enabled: boolean;
  config: Record<string, unknown>;
  encryptedSecret: string | null | undefined;
}

export interface ProjectConnectorSetEnabledInput {
  projectId: string;
  kind: string;
  enabled: boolean;
}

export interface ProjectConnectorCredential {
  projectId: string;
  kind: string;
  enabled: boolean;
  config: Record<string, unknown>;
  encryptedSecret: string | null;
}

export interface ProjectConnectorSecretSwapInput {
  projectId: string;
  kind: string;
  expectedEncryptedSecret: string;
  encryptedSecret: string;
  updatedAt: number;
}

export interface ProjectConnectorsStore {
  list(input: { projectId: string }): Promise<ProjectConnectorRecord[]>;
  upsert(input: ProjectConnectorUpsertInput): Promise<ProjectConnectorRecord>;
  setEnabled(input: ProjectConnectorSetEnabledInput): Promise<ProjectConnectorRecord | null>;
  delete(input: { projectId: string; kind: string }): Promise<void>;
  getCredential(input: {
    projectId: string;
    kind: string;
  }): Promise<ProjectConnectorCredential | null>;
  compareAndSwapSecret(input: ProjectConnectorSecretSwapInput): Promise<boolean>;
}
