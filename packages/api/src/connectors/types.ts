export { projectConnectorKinds, isProjectConnectorKind } from './catalog.js';
import type { ProjectConnectorKind } from './catalog.js';
export type { ProjectConnectorKind } from './catalog.js';

export interface GitHubConnectorConfig {
  accountName: string;
  defaultOwner: string;
  defaultRepo: string;
}

export interface GitLabConnectorConfig {
  instanceUrl: string;
  accountName: string;
  defaultNamespace: string;
  defaultProject: string;
}

export interface LinearConnectorConfig {
  workspaceName: string;
  defaultTeamId: string;
  defaultProjectId: string;
}

export interface JiraConnectorConfig {
  siteUrl: string;
  defaultProjectKey: string;
  defaultIssueType: string;
}

export interface HuggingFaceConnectorConfig {
  accountName: string;
  defaultRepo: string;
}

export interface ConnectorConfigByKind {
  github: GitHubConnectorConfig;
  gitlab: GitLabConnectorConfig;
  linear: LinearConnectorConfig;
  jira: JiraConnectorConfig;
  huggingface: HuggingFaceConnectorConfig;
}
export type ProjectConnectorConfig = ConnectorConfigByKind[ProjectConnectorKind];
export type ProjectConnectorStatus = 'not_configured' | 'configured' | 'error';

export interface ProjectConnectorRecord<K extends ProjectConnectorKind = ProjectConnectorKind> {
  projectId: string;
  kind: K;
  enabled: boolean;
  status: ProjectConnectorStatus;
  config: ConnectorConfigByKind[K];
  hasSecret: boolean;
  lastSyncAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}
