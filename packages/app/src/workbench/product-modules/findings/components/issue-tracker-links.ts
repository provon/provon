import type {
  GitHubConnectorConfig,
  GitLabConnectorConfig,
  JiraConnectorConfig,
  LinearConnectorConfig,
  ProjectConnectorRecord,
} from '@provon/api/connectors/types';
import type { FindingWorkItemProvider } from '@provon/diagnostics/work-items';

/** Label Provon puts on every repair issue it creates (see FINDING_WORK_ITEM_LABELS). */
const REPAIR_LABEL = 'provon-repair';

/**
 * Where a connected tracker sends new repair issues, read from the connector's
 * default configuration. `destination` is null when work-item creation would
 * fail for lack of a default target; `issuesUrl` is null when no link can be
 * built that lists exactly Provon's repair issues.
 */
export interface IssueTrackerTarget {
  destination: string | null;
  issuesUrl: string | null;
}

export function issueTrackerTarget(
  connector: Pick<ProjectConnectorRecord, 'kind' | 'config'>,
): IssueTrackerTarget {
  switch (connector.kind as FindingWorkItemProvider) {
    case 'github':
      return githubTarget(connector.config as GitHubConnectorConfig);
    case 'gitlab':
      return gitlabTarget(connector.config as GitLabConnectorConfig);
    case 'jira':
      return jiraTarget(connector.config as JiraConnectorConfig);
    case 'linear':
      return linearTarget(connector.config as LinearConnectorConfig);
    default:
      return { destination: null, issuesUrl: null };
  }
}

function githubTarget(config: GitHubConnectorConfig): IssueTrackerTarget {
  const owner = config.defaultOwner?.trim();
  const repo = config.defaultRepo?.trim();
  if (!owner || !repo) return { destination: null, issuesUrl: null };
  const query = new URLSearchParams({ q: `is:issue label:${REPAIR_LABEL}` });
  return {
    destination: `${owner}/${repo}`,
    issuesUrl: `https://github.com/${segment(owner)}/${segment(repo)}/issues?${query}`,
  };
}

function gitlabTarget(config: GitLabConnectorConfig): IssueTrackerTarget {
  const path = [config.defaultNamespace, config.defaultProject]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join('/');
  if (!path) return { destination: null, issuesUrl: null };
  const base = httpsBase(config.instanceUrl) ?? 'https://gitlab.com';
  const query = new URLSearchParams({ 'label_name[]': REPAIR_LABEL });
  return {
    destination: path,
    issuesUrl: `${base}/${path.split('/').map(segment).join('/')}/-/issues?${query}`,
  };
}

function jiraTarget(config: JiraConnectorConfig): IssueTrackerTarget {
  const projectKey = config.defaultProjectKey?.trim();
  const issueType = config.defaultIssueType?.trim();
  if (!projectKey || !issueType) return { destination: null, issuesUrl: null };
  const base = httpsBase(config.siteUrl);
  const jql = new URLSearchParams({
    jql: `project = "${projectKey.replace(/"/g, '\\"')}" AND labels = ${REPAIR_LABEL}`,
  });
  return {
    destination: `${projectKey} · ${issueType}`,
    issuesUrl: base ? `${base}/issues/?${jql}` : null,
  };
}

function linearTarget(config: LinearConnectorConfig): IssueTrackerTarget {
  const teamId = config.defaultTeamId?.trim();
  if (!teamId) return { destination: null, issuesUrl: null };
  const workspace = config.workspaceName?.trim();
  // Linear issues carry only a description marker, not the repair label, so
  // there is no filtered issue list to link to.
  return { destination: workspace ? `${workspace} · ${teamId}` : teamId, issuesUrl: null };
}

/** Normalizes a configured base URL; rejects anything but http(s) so it is safe as an href. */
function httpsBase(value: string | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

function segment(value: string): string {
  return encodeURIComponent(value);
}
