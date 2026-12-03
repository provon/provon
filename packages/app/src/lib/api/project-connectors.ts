import type {
  ProjectConnectorConfig,
  ProjectConnectorKind,
  ProjectConnectorRecord,
} from '@provon/api/workbench/api-types';
import { encodePath, type ApiClient } from './client';

const CONNECTORS_BASE = '/integrations';

export function listProjectConnectors(client: ApiClient): Promise<ProjectConnectorRecord[]> {
  return client.get(CONNECTORS_BASE);
}

export function updateProjectConnector(
  client: ApiClient,
  kind: ProjectConnectorKind,
  input: {
    enabled: boolean;
    config?: ProjectConnectorConfig;
    secret?: string | null;
  },
): Promise<ProjectConnectorRecord> {
  return client.put(`${CONNECTORS_BASE}/${encodePath(kind)}`, input);
}

export function deleteProjectConnector(
  client: ApiClient,
  kind: ProjectConnectorKind,
): Promise<unknown> {
  return client.delete(`${CONNECTORS_BASE}/${encodePath(kind)}`);
}

export function setProjectConnectorEnabled(
  client: ApiClient,
  kind: ProjectConnectorKind,
  enabled: boolean,
): Promise<ProjectConnectorRecord> {
  return client.patch(`${CONNECTORS_BASE}/${encodePath(kind)}`, { enabled });
}
