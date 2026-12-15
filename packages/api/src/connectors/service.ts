import { isProjectConnectorKind } from '@provon/connectors/catalog';
import { projectConnectorConfig } from './config.js';
import { projectConnectorRecord } from './records.js';
import { encryptConnectorSecret } from './secrets.js';
import type {
  ProjectConnectorConfig,
  ProjectConnectorKind,
  ProjectConnectorRecord,
} from '@provon/connectors/types';
import type { ProjectConnectorsStore } from '@provon/meta-store/connectors/types';
import { WorkspaceValidationError } from '@provon/tenancy/workspace-store';
import type { SessionUser } from '@provon/tenancy/session-user';
import { assertProjectPermission } from '../auth/session-authorization.js';

export interface ProjectConnectorsServiceOptions {
  projectConnectorsStore: ProjectConnectorsStore;
  credentialSecretKey: string;
}

export class ProjectConnectorsService {
  private readonly projectConnectorsStore: ProjectConnectorsStore;
  private readonly credentialSecretKey: string;

  constructor(options: ProjectConnectorsServiceOptions) {
    this.projectConnectorsStore = options.projectConnectorsStore;
    this.credentialSecretKey = options.credentialSecretKey;
  }

  async listProjectConnectorsForUser(user: SessionUser, projectId: string) {
    assertProjectPermission(user, projectId, 'project:read');
    const records = await this.projectConnectorsStore.list({ projectId });
    return records
      .filter((record) => isProjectConnectorKind(record.kind))
      .map(projectConnectorRecord);
  }

  async updateProjectConnectorForUser(
    user: SessionUser,
    projectId: string,
    input: {
      kind: ProjectConnectorKind;
      enabled?: boolean;
      config?: ProjectConnectorConfig;
      secret?: string | null;
    },
  ) {
    assertProjectPermission(user, projectId, 'project:update');
    const existing = await this.projectConnectorsStore.getCredential({
      projectId,
      kind: input.kind,
    });
    const configInput = input.config ?? existing?.config;
    if (!configInput) {
      throw new WorkspaceValidationError('connector config is required for initial setup');
    }
    const config = projectConnectorConfig(input.kind, configInput);
    const secret =
      typeof input.secret === 'string' && input.secret.trim() ? input.secret.trim() : null;
    const encryptedSecret = secret
      ? await encryptConnectorSecret({
          authSecret: this.credentialSecretKey,
          projectId,
          kind: input.kind,
          secret,
        })
      : input.secret === undefined
        ? undefined
        : null;

    const record = await this.projectConnectorsStore.upsert({
      projectId,
      kind: input.kind,
      enabled: input.enabled ?? existing?.enabled ?? true,
      config: { ...config },
      encryptedSecret,
    });
    return projectConnectorRecord(record);
  }

  async setProjectConnectorEnabledForUser(
    user: SessionUser,
    projectId: string,
    input: {
      kind: ProjectConnectorKind;
      enabled: boolean;
    },
  ): Promise<ProjectConnectorRecord | null> {
    assertProjectPermission(user, projectId, 'project:update');
    const record = await this.projectConnectorsStore.setEnabled({
      projectId,
      kind: input.kind,
      enabled: input.enabled,
    });
    return record ? projectConnectorRecord(record) : null;
  }

  async deleteProjectConnectorForUser(
    user: SessionUser,
    projectId: string,
    input: { kind: ProjectConnectorKind },
  ) {
    assertProjectPermission(user, projectId, 'project:update');
    return this.projectConnectorsStore.delete({ projectId, kind: input.kind });
  }
}
