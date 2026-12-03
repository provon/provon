import type { JiraConnectorConfig } from '../../connectors/types.js';
import type {
  ExternalFindingWorkItemSnapshot,
  FindingWorkItem,
  FindingWorkItemAdapter,
  FindingHandoffRequest,
} from '@provon/diagnostics/work-items';
import {
  ConnectorCredentialBroker,
  type ConnectorCredentialBrokerOptions,
} from '../../connectors/credentials.js';

interface JiraIssue {
  id: string;
  key: string;
  fields?: {
    updated?: string | null;
    labels?: string[];
    status?: {
      id?: string | null;
      name?: string | null;
      statusCategory?: { key?: string | null } | null;
    } | null;
    resolution?: { name?: string | null } | null;
  };
}

export class JiraFindingWorkItemAdapter implements FindingWorkItemAdapter {
  readonly provider = 'jira' as const;
  private readonly credentials: ConnectorCredentialBroker;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ConnectorCredentialBrokerOptions) {
    this.credentials = new ConnectorCredentialBroker(options);
    this.fetchImpl = options.fetch ?? fetch;
  }

  async findExisting(
    projectId: string,
    request: FindingHandoffRequest,
  ): Promise<ExternalFindingWorkItemSnapshot | null> {
    const credential = await this.credentials.load(projectId, this.provider);
    const destination = resolveDestination(
      credential.config,
      credential.metadata,
      request.destination,
    );
    const markerLabel = await jiraWorkItemLabel(request.handoffId);
    const result = await this.request<{ issues?: JiraIssue[] }>(
      destination.cloudId,
      credential.token,
      '/rest/api/3/search/jql',
      {
        method: 'POST',
        body: JSON.stringify({
          jql: `project = "${escapeJql(destination.projectKey)}" AND labels = "${markerLabel}"`,
          fields: ['status', 'resolution', 'updated', 'labels'],
          maxResults: 10,
        }),
      },
    );
    const issue = result.issues?.[0];
    return issue ? snapshot(destination, issue) : null;
  }

  async create(
    projectId: string,
    request: FindingHandoffRequest,
  ): Promise<ExternalFindingWorkItemSnapshot> {
    const credential = await this.credentials.load(projectId, this.provider);
    const destination = resolveDestination(
      credential.config,
      credential.metadata,
      request.destination,
    );
    const markerLabel = await jiraWorkItemLabel(request.handoffId);
    const created = await this.request<{ id?: string; key?: string }>(
      destination.cloudId,
      credential.token,
      '/rest/api/3/issue',
      {
        method: 'POST',
        body: JSON.stringify({
          fields: {
            project: { key: destination.projectKey },
            issuetype: { name: destination.issueType },
            summary: request.title,
            description: markdownToAdf(request.body),
            labels: uniqueStrings([...request.labels, markerLabel]),
          },
          properties: [
            {
              key: 'provon.artifact',
              value: {
                handoffId: request.handoffId,
              },
            },
          ],
        }),
      },
    );
    if (!created.id && !created.key) {
      throw new Error('Jira issue creation returned no issue identity');
    }
    const issue = await this.fetchIssue(destination, credential.token, created.id ?? created.key!);
    if (!issue) throw new Error('Jira issue disappeared after creation');
    return snapshot(destination, issue);
  }

  async fetch(
    projectId: string,
    workItem: FindingWorkItem,
  ): Promise<ExternalFindingWorkItemSnapshot | null> {
    const credential = await this.credentials.load(projectId, this.provider);
    const destination = resolveDestination(
      credential.config,
      credential.metadata,
      workItem.destination,
    );
    const issueId = workItem.externalId ?? workItem.externalKey;
    if (!issueId) return null;
    const issue = await this.fetchIssue(destination, credential.token, issueId);
    return issue ? snapshot(destination, issue) : null;
  }

  private fetchIssue(
    destination: JiraDestination,
    token: string,
    issueId: string,
  ): Promise<JiraIssue | null> {
    return this.requestOrNull<JiraIssue>(
      destination.cloudId,
      token,
      `/rest/api/3/issue/${encodeURIComponent(issueId)}?fields=status,resolution,updated,labels`,
    );
  }

  private async request<T>(
    cloudId: string,
    token: string,
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const response = await this.fetchImpl(jiraApiUrl(cloudId, path), {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        'content-type': 'application/json',
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    const body = (await response.json().catch(() => null)) as
      | (T & { errorMessages?: string[]; errors?: Record<string, string> })
      | null;
    if (!response.ok || !body) {
      const detail = body?.errorMessages?.join('; ') || formatErrors(body?.errors);
      throw new Error(
        `Jira API request failed with status ${response.status}${detail ? `: ${detail}` : ''}`,
      );
    }
    return body;
  }

  private async requestOrNull<T>(cloudId: string, token: string, path: string): Promise<T | null> {
    const response = await this.fetchImpl(jiraApiUrl(cloudId, path), {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
    if (response.status === 404) return null;
    const body = (await response.json().catch(() => null)) as T | null;
    if (!response.ok || !body) {
      throw new Error(`Jira API request failed with status ${response.status}`);
    }
    return body;
  }
}

interface JiraDestination {
  cloudId: string;
  siteUrl: string;
  projectKey: string;
  issueType: string;
}

function resolveDestination(
  config: JiraConnectorConfig,
  credentialMetadata: Record<string, unknown>,
  requested: Record<string, string>,
): JiraDestination {
  const configuredCloudId = stringValue(credentialMetadata.cloud_id);
  const cloudId = requested.cloudId || configuredCloudId;
  if (!cloudId) throw new Error('Jira integration has no selected cloud site');
  if (configuredCloudId && cloudId !== configuredCloudId) {
    throw new Error('Jira work item belongs to a different configured cloud site');
  }
  const projectKey = requested.projectKey || config.defaultProjectKey;
  const issueType = requested.issueType || config.defaultIssueType;
  if (!projectKey || !issueType) {
    throw new Error('Jira work item creation requires a project and issue type');
  }
  const siteUrl = requested.siteUrl || config.siteUrl;
  if (!siteUrl) throw new Error('Jira integration has no configured site URL');
  return {
    cloudId,
    siteUrl: siteUrl.replace(/\/+$/, ''),
    projectKey,
    issueType,
  };
}

function snapshot(destination: JiraDestination, issue: JiraIssue): ExternalFindingWorkItemSnapshot {
  const category = issue.fields?.status?.statusCategory?.key?.toLowerCase() ?? '';
  const resolution = issue.fields?.resolution?.name?.trim().toLowerCase() ?? '';
  const canceled =
    category === 'done' &&
    ['duplicate', "won't do", 'wont do', 'cannot reproduce', 'declined', 'canceled'].includes(
      resolution,
    );
  const status = canceled
    ? 'canceled'
    : category === 'done'
      ? 'done'
      : category === 'indeterminate'
        ? 'doing'
        : category === 'new'
          ? 'todo'
          : 'unknown';
  return {
    destination: { ...destination },
    externalId: issue.id,
    externalKey: issue.key,
    url: `${destination.siteUrl}/browse/${encodeURIComponent(issue.key)}`,
    status,
    nativeStatusId: issue.fields?.status?.id ?? null,
    nativeStatusName: issue.fields?.status?.name ?? null,
    remoteUpdatedAt: timestamp(issue.fields?.updated),
    verification: 'unverified',
  };
}

export async function jiraWorkItemLabel(workItemId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(workItemId));
  return `provon-${Array.from(new Uint8Array(digest))
    .slice(0, 12)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')}`;
}

export function markdownToAdf(markdown: string): Record<string, unknown> {
  const content = markdown
    .split(/\r?\n/)
    .filter((line, index, lines) => line.trim() || lines[index - 1]?.trim())
    .map((line) => {
      const heading = /^(#{1,3})\s+(.+)$/.exec(line);
      if (heading) {
        return {
          type: 'heading',
          attrs: { level: heading[1]!.length },
          content: [{ type: 'text', text: heading[2]! }],
        };
      }
      return {
        type: 'paragraph',
        content: line ? [{ type: 'text', text: line }] : [],
      };
    });
  if (content.length === 0) {
    content.push({ type: 'paragraph', content: [] });
  }
  return { type: 'doc', version: 1, content };
}

function jiraApiUrl(cloudId: string, path: string): string {
  return `https://api.atlassian.com/ex/jira/${encodeURIComponent(cloudId)}${path}`;
}

function escapeJql(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function formatErrors(errors: Record<string, string> | undefined): string {
  return errors ? Object.values(errors).join('; ') : '';
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function timestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}
