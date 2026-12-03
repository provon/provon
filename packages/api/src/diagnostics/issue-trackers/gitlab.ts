import { normalizedBaseUrl } from '../../connectors/base-url.js';
import type { GitLabConnectorConfig } from '../../connectors/types.js';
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

interface GitLabIssueResponse {
  id: number;
  iid: number;
  state: string;
  title: string;
  description?: string | null;
  web_url: string;
  updated_at?: string | null;
  labels?: string[];
}

export class GitLabFindingWorkItemAdapter implements FindingWorkItemAdapter {
  readonly provider = 'gitlab' as const;
  private readonly credentials: ConnectorCredentialBroker;
  private readonly fetchImpl: typeof fetch;
  private readonly allowPrivateBaseUrls: boolean;

  constructor(options: ConnectorCredentialBrokerOptions) {
    this.credentials = new ConnectorCredentialBroker(options);
    this.fetchImpl = options.fetch ?? fetch;
    this.allowPrivateBaseUrls = options.allowPrivateBaseUrls ?? false;
  }

  async findExisting(
    projectId: string,
    request: FindingHandoffRequest,
  ): Promise<ExternalFindingWorkItemSnapshot | null> {
    const credential = await this.credentials.load(projectId, this.provider);
    const destination = resolveDestination(
      credential.config,
      request.destination,
      this.allowPrivateBaseUrls,
    );
    const marker = gitlabWorkItemMarker(request.handoffId);
    const path =
      `/api/v4/projects/${encodeURIComponent(destination.projectPath)}/issues` +
      `?scope=all&state=all&in=description&search=${encodeURIComponent(marker)}` +
      '&per_page=100';
    const issues = await this.request<GitLabIssueResponse[]>(
      destination.instanceUrl,
      credential.token,
      path,
    );
    const existing = issues.find((issue) => issue.description?.includes(marker));
    return existing ? snapshot(destination, existing) : null;
  }

  async create(
    projectId: string,
    request: FindingHandoffRequest,
  ): Promise<ExternalFindingWorkItemSnapshot> {
    const credential = await this.credentials.load(projectId, this.provider);
    const destination = resolveDestination(
      credential.config,
      request.destination,
      this.allowPrivateBaseUrls,
    );
    const issue = await this.request<GitLabIssueResponse>(
      destination.instanceUrl,
      credential.token,
      `/api/v4/projects/${encodeURIComponent(destination.projectPath)}/issues`,
      {
        method: 'POST',
        body: JSON.stringify({
          title: request.title,
          description: appendMarker(request.body, gitlabWorkItemMarker(request.handoffId)),
          labels: uniqueStrings(request.labels).join(','),
        }),
      },
    );
    return snapshot(destination, issue);
  }

  async fetch(
    projectId: string,
    workItem: FindingWorkItem,
  ): Promise<ExternalFindingWorkItemSnapshot | null> {
    const credential = await this.credentials.load(projectId, this.provider);
    const destination = resolveDestination(
      credential.config,
      workItem.destination,
      this.allowPrivateBaseUrls,
    );
    const iid = workItem.destination.issueIid ?? issueIid(workItem.externalKey);
    if (!iid) return null;
    return this.requestOrNull<GitLabIssueResponse>(
      destination.instanceUrl,
      credential.token,
      `/api/v4/projects/${encodeURIComponent(destination.projectPath)}/issues/${encodeURIComponent(iid)}`,
    ).then((issue) => (issue ? snapshot(destination, issue) : null));
  }

  private async request<T>(
    baseUrl: string,
    token: string,
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const response = await this.fetchImpl(`${baseUrl}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        'content-type': 'application/json',
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    const body = (await response.json().catch(() => null)) as
      | (T & { message?: string | Record<string, unknown> })
      | null;
    if (!response.ok || !body) {
      throw new Error(
        `GitLab API request failed with status ${response.status}${body?.message ? `: ${JSON.stringify(body.message)}` : ''}`,
      );
    }
    return body;
  }

  private async requestOrNull<T>(baseUrl: string, token: string, path: string): Promise<T | null> {
    const response = await this.fetchImpl(`${baseUrl}${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
    if (response.status === 404) return null;
    const body = (await response.json().catch(() => null)) as T | null;
    if (!response.ok || !body) {
      throw new Error(`GitLab API request failed with status ${response.status}`);
    }
    return body;
  }
}

export function gitlabWorkItemMarker(workItemId: string): string {
  return `<!-- provon-work-item:${encodeURIComponent(workItemId)} -->`;
}

function resolveDestination(
  config: GitLabConnectorConfig,
  requested: Record<string, string>,
  allowPrivateBaseUrls: boolean,
): { instanceUrl: string; projectPath: string } {
  const configuredInstance = normalizedBaseUrl(
    config.instanceUrl || 'https://gitlab.com',
    allowPrivateBaseUrls,
  );
  const requestedInstance = requested.instanceUrl
    ? normalizedBaseUrl(requested.instanceUrl, allowPrivateBaseUrls)
    : configuredInstance;
  if (requestedInstance !== configuredInstance) {
    throw new Error('GitLab work item belongs to a different configured instance');
  }
  const projectPath =
    requested.projectPath ||
    [config.defaultNamespace, config.defaultProject].filter(Boolean).join('/');
  if (!projectPath) {
    throw new Error('GitLab work item creation requires a project');
  }
  return { instanceUrl: requestedInstance, projectPath };
}

function snapshot(
  destination: { instanceUrl: string; projectPath: string },
  issue: GitLabIssueResponse,
): ExternalFindingWorkItemSnapshot {
  const canceled = (issue.labels ?? []).some((label) =>
    ['canceled', 'cancelled', 'duplicate', 'wontfix', "won't fix"].includes(
      label.trim().toLowerCase(),
    ),
  );
  const status = canceled ? 'canceled' : issue.state === 'closed' ? 'done' : 'todo';
  const externalKey = `${destination.projectPath}#${issue.iid}`;
  return {
    destination: {
      ...destination,
      issueIid: String(issue.iid),
    },
    externalId: String(issue.id),
    externalKey,
    url: issue.web_url,
    status,
    nativeStatusId: issue.state,
    nativeStatusName: issue.state === 'closed' ? 'Closed' : 'Open',
    remoteUpdatedAt: timestamp(issue.updated_at),
    verification: 'unverified',
  };
}

function issueIid(externalKey: string | null): string | null {
  const match = externalKey ? /#(\d+)$/.exec(externalKey) : null;
  return match?.[1] ?? null;
}

function appendMarker(body: string, marker: string): string {
  const trimmed = body.trimEnd();
  return trimmed ? `${trimmed}\n\n${marker}` : marker;
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function timestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}
