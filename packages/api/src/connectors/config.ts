import type {
  ConnectorConfigByKind,
  GitHubConnectorConfig,
  GitLabConnectorConfig,
  HuggingFaceConnectorConfig,
  JiraConnectorConfig,
  LinearConnectorConfig,
  ProjectConnectorKind,
  ProjectConnectorConfig,
} from '@provon/connectors/types';
import { WorkspaceValidationError } from '@provon/tenancy/workspace-store';
import { isRecord } from '../http/request/payload.js';

export function projectConnectorConfig<K extends ProjectConnectorKind>(
  kind: K,
  value: unknown,
): ConnectorConfigByKind[K] {
  if (!isRecord(value)) {
    throw new WorkspaceValidationError('connector config must be a JSON object');
  }
  const normalized = normalizeConfig(kind, value);
  return normalized as ConnectorConfigByKind[K];
}

function normalizeConfig(
  kind: ProjectConnectorKind,
  value: Record<string, unknown>,
): ProjectConnectorConfig {
  switch (kind) {
    case 'github':
      return {
        accountName: stringField(value, 'accountName'),
        defaultOwner: stringField(value, 'defaultOwner'),
        defaultRepo: stringField(value, 'defaultRepo'),
      } satisfies GitHubConnectorConfig;
    case 'gitlab':
      return {
        instanceUrl: stringField(value, 'instanceUrl', 'https://gitlab.com'),
        accountName: stringField(value, 'accountName'),
        defaultNamespace: stringField(value, 'defaultNamespace'),
        defaultProject: stringField(value, 'defaultProject'),
      } satisfies GitLabConnectorConfig;
    case 'linear':
      return {
        workspaceName: stringField(value, 'workspaceName'),
        defaultTeamId: stringField(value, 'defaultTeamId'),
        defaultProjectId: stringField(value, 'defaultProjectId'),
      } satisfies LinearConnectorConfig;
    case 'jira':
      return {
        siteUrl: stringField(value, 'siteUrl'),
        defaultProjectKey: stringField(value, 'defaultProjectKey'),
        defaultIssueType: stringField(value, 'defaultIssueType'),
      } satisfies JiraConnectorConfig;
    case 'huggingface':
      return {
        accountName: stringField(value, 'accountName'),
        defaultRepo: stringField(value, 'defaultRepo'),
      } satisfies HuggingFaceConnectorConfig;
  }
}

function stringField(value: Record<string, unknown>, field: string, fallback = ''): string {
  const entry = value[field];
  return typeof entry === 'string' ? entry.trim() : fallback;
}
