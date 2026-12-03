import type {
  GitHubConnectorConfig,
  GitLabConnectorConfig,
  JiraConnectorConfig,
  LinearConnectorConfig,
  ProjectConnectorConfig,
  ProjectConnectorRecord,
} from '@provon/api/connectors/types';
import type { FindingWorkItemProvider } from '@provon/diagnostics/work-items';

export type IssueTrackerKind = FindingWorkItemProvider;

export interface IssueTrackerField {
  name: string;
  label: string;
  placeholder: string;
  /** Full width in the form grid. */
  wide?: boolean;
}

export interface IssueTrackerDefinition {
  kind: IssueTrackerKind;
  name: string;
  icon: string;
  secretLabel: string;
  secretPlaceholder: string;
  fields: IssueTrackerField[];
}

export const issueTrackerDefinitions: IssueTrackerDefinition[] = [
  {
    kind: 'github',
    name: 'GitHub',
    icon: '/icons/github.svg',
    secretLabel: 'GitHub token',
    secretPlaceholder: 'ghp_... or github_pat_...',
    fields: [
      { name: 'accountName', label: 'Account', placeholder: 'Acme GitHub' },
      { name: 'defaultOwner', label: 'Default owner', placeholder: 'acme-inc' },
      { name: 'defaultRepo', label: 'Default repo', placeholder: 'backend' },
    ],
  },
  {
    kind: 'gitlab',
    name: 'GitLab',
    icon: '/icons/gitlab.svg',
    secretLabel: 'GitLab token',
    secretPlaceholder: 'glpat-... or OAuth token',
    fields: [
      { name: 'instanceUrl', label: 'Instance URL', placeholder: 'https://gitlab.com' },
      { name: 'accountName', label: 'Account', placeholder: 'Acme GitLab' },
      { name: 'defaultNamespace', label: 'Default namespace', placeholder: 'acme/platform' },
      { name: 'defaultProject', label: 'Default project', placeholder: 'api' },
    ],
  },
  {
    kind: 'linear',
    name: 'Linear',
    icon: '/icons/linear.svg',
    secretLabel: 'Linear API key',
    secretPlaceholder: 'lin_api_...',
    fields: [
      { name: 'workspaceName', label: 'Workspace', placeholder: 'Acme Linear' },
      { name: 'defaultTeamId', label: 'Default team ID', placeholder: 'ENG' },
      { name: 'defaultProjectId', label: 'Default project ID', placeholder: 'Optional' },
    ],
  },
  {
    kind: 'jira',
    name: 'Jira',
    icon: '/icons/jira.svg',
    secretLabel: 'Jira credential',
    secretPlaceholder: 'email@example.com:api_token or personal access token',
    fields: [
      { name: 'siteUrl', label: 'Site URL', placeholder: 'https://acme.atlassian.net' },
      { name: 'defaultProjectKey', label: 'Default project key', placeholder: 'ENG' },
      { name: 'defaultIssueType', label: 'Default issue type', placeholder: 'Bug' },
    ],
  },
];

export function getIssueTrackerDefinition(kind: string): IssueTrackerDefinition | undefined {
  return issueTrackerDefinitions.find((definition) => definition.kind === kind);
}

export type IssueTrackerFormConfig =
  | GitHubConnectorConfig
  | GitLabConnectorConfig
  | LinearConnectorConfig
  | JiraConnectorConfig;

/** Reads typed config defaults from a stored connector record. */
export function issueTrackerConfig(
  kind: IssueTrackerKind,
  record: ProjectConnectorRecord | undefined,
): Record<string, string> {
  const config = (record?.config ?? {}) as Partial<
    GitHubConnectorConfig & GitLabConnectorConfig & LinearConnectorConfig & JiraConnectorConfig
  >;
  switch (kind) {
    case 'github':
      return {
        accountName: config.accountName ?? '',
        defaultOwner: config.defaultOwner ?? '',
        defaultRepo: config.defaultRepo ?? '',
      };
    case 'gitlab':
      return {
        instanceUrl: config.instanceUrl ?? 'https://gitlab.com',
        accountName: config.accountName ?? '',
        defaultNamespace: config.defaultNamespace ?? '',
        defaultProject: config.defaultProject ?? '',
      };
    case 'linear':
      return {
        workspaceName: config.workspaceName ?? '',
        defaultTeamId: config.defaultTeamId ?? '',
        defaultProjectId: config.defaultProjectId ?? '',
      };
    case 'jira':
      return {
        siteUrl: config.siteUrl ?? '',
        defaultProjectKey: config.defaultProjectKey ?? '',
        defaultIssueType: config.defaultIssueType ?? '',
      };
  }
}

/** Converts the dialog form into the connector config resource. */
export function issueTrackerConfigFromForm(
  kind: IssueTrackerKind,
  values: Record<string, string>,
): ProjectConnectorConfig {
  switch (kind) {
    case 'github':
      return {
        accountName: values.accountName ?? '',
        defaultOwner: values.defaultOwner ?? '',
        defaultRepo: values.defaultRepo ?? '',
      };
    case 'gitlab':
      return {
        instanceUrl: values.instanceUrl || 'https://gitlab.com',
        accountName: values.accountName ?? '',
        defaultNamespace: values.defaultNamespace ?? '',
        defaultProject: values.defaultProject ?? '',
      };
    case 'linear':
      return {
        workspaceName: values.workspaceName ?? '',
        defaultTeamId: values.defaultTeamId ?? '',
        defaultProjectId: values.defaultProjectId ?? '',
      };
    case 'jira':
      return {
        siteUrl: values.siteUrl ?? '',
        defaultProjectKey: values.defaultProjectKey ?? '',
        defaultIssueType: values.defaultIssueType ?? '',
      };
  }
}
