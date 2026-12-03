import type { GitHubConnectorConfig } from '../../connectors/types.js';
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

const GITHUB_API = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';

interface GitHubIssue {
  id: number;
  number: number;
  html_url: string;
  state: string;
  body?: string | null;
  updated_at?: string | null;
  pull_request?: unknown;
}

interface GitHubPull {
  number: number;
  html_url: string;
  merged: boolean;
  head?: { sha?: string | null } | null;
}

export class GitHubFindingWorkItemAdapter implements FindingWorkItemAdapter {
  readonly provider = 'github' as const;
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
    const destination = resolveDestination(credential.config, request.destination);
    const marker = githubWorkItemMarker(request.handoffId);
    for (let page = 1; page <= 10; page += 1) {
      const issues = await this.request<GitHubIssue[]>(
        credential.token,
        `/repos/${repoPath(destination)}/issues?state=all&per_page=100&page=${page}`,
      );
      const issue = issues.find((item) => !item.pull_request && item.body?.includes(marker));
      if (issue) return this.snapshot(credential.token, destination, issue);
      if (issues.length < 100) break;
    }
    return null;
  }

  async create(
    projectId: string,
    request: FindingHandoffRequest,
  ): Promise<ExternalFindingWorkItemSnapshot> {
    const credential = await this.credentials.load(projectId, this.provider);
    const destination = resolveDestination(credential.config, request.destination);
    const issue = await this.request<GitHubIssue>(
      credential.token,
      `/repos/${repoPath(destination)}/issues`,
      {
        method: 'POST',
        body: JSON.stringify({
          title: request.title,
          body: appendMarker(request.body, githubWorkItemMarker(request.handoffId)),
          labels: uniqueStrings(request.labels),
        }),
      },
    );
    return this.snapshot(credential.token, destination, issue);
  }

  async fetch(
    projectId: string,
    workItem: FindingWorkItem,
  ): Promise<ExternalFindingWorkItemSnapshot | null> {
    const credential = await this.credentials.load(projectId, this.provider);
    const destination = resolveDestination(credential.config, workItem.destination);
    const issueNumber =
      workItem.destination.issueNumber || issueNumberFromKey(workItem.externalKey);
    if (!issueNumber) return null;
    const issue = await this.getOrNull<GitHubIssue>(
      credential.token,
      `/repos/${repoPath(destination)}/issues/${encodeURIComponent(issueNumber)}`,
    );
    return issue ? this.snapshot(credential.token, destination, issue) : null;
  }

  private async snapshot(
    token: string,
    destination: GithubDestination,
    issue: GitHubIssue,
  ): Promise<ExternalFindingWorkItemSnapshot> {
    const pull = await this.linkedPull(token, destination, issue.number);
    const ciStatus = pull?.head?.sha
      ? await this.ciStatus(token, destination, pull.head.sha)
      : 'unknown';
    const status = issue.state === 'closed' || pull?.merged ? 'done' : pull ? 'doing' : 'todo';
    return {
      destination: {
        ...destination,
        issueNumber: String(issue.number),
      },
      externalId: String(issue.id),
      externalKey: `${destination.owner}/${destination.repo}#${issue.number}`,
      url: issue.html_url,
      status,
      nativeStatusId: issue.state,
      nativeStatusName: issue.state === 'closed' ? 'Closed' : 'Open',
      remoteUpdatedAt: timestamp(issue.updated_at),
      verification: pull?.merged && ciStatus === 'success' ? 'verified' : 'unverified',
    };
  }

  private async linkedPull(
    token: string,
    destination: GithubDestination,
    issueNumber: number,
  ): Promise<GitHubPull | null> {
    const query = `repo:${destination.owner}/${destination.repo} type:pr ${issueNumber}`;
    const search = await this.getOrNull<{ items?: Array<{ number?: number }> }>(
      token,
      `/search/issues?q=${encodeURIComponent(query)}&per_page=5`,
    );
    let fallback: GitHubPull | null = null;
    for (const candidate of search?.items ?? []) {
      if (!candidate.number) continue;
      const pull = await this.getOrNull<GitHubPull>(
        token,
        `/repos/${repoPath(destination)}/pulls/${candidate.number}`,
      );
      if (!pull) continue;
      if (pull.merged) return pull;
      fallback ??= pull;
    }
    return fallback;
  }

  private async ciStatus(
    token: string,
    destination: GithubDestination,
    sha: string,
  ): Promise<'success' | 'failure' | 'pending' | 'unknown'> {
    const result = await this.getOrNull<{
      check_runs?: Array<{ status?: string | null; conclusion?: string | null }>;
    }>(token, `/repos/${repoPath(destination)}/commits/${encodeURIComponent(sha)}/check-runs`);
    const runs = result?.check_runs ?? [];
    if (runs.length === 0) return 'unknown';
    if (
      runs.some(
        (run) =>
          run.status === 'completed' &&
          ['failure', 'timed_out', 'cancelled', 'action_required'].includes(run.conclusion ?? ''),
      )
    ) {
      return 'failure';
    }
    if (
      runs.some(
        (run) =>
          run.status !== 'completed' ||
          !['success', 'neutral', 'skipped'].includes(run.conclusion ?? ''),
      )
    ) {
      return 'pending';
    }
    return 'success';
  }

  private async request<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.fetchImpl(`${GITHUB_API}${path}`, {
      ...init,
      headers: this.headers(token, init.headers),
    });
    const body = (await response.json().catch(() => null)) as (T & { message?: string }) | null;
    if (!response.ok || !body) {
      throw new Error(
        `GitHub API request failed with status ${response.status}${body?.message ? `: ${body.message}` : ''}`,
      );
    }
    return body;
  }

  private async getOrNull<T>(token: string, path: string): Promise<T | null> {
    const response = await this.fetchImpl(`${GITHUB_API}${path}`, {
      headers: this.headers(token),
    });
    if (response.status === 404) return null;
    const body = (await response.json().catch(() => null)) as T | null;
    if (!response.ok || !body) {
      throw new Error(`GitHub API request failed with status ${response.status}`);
    }
    return body;
  }

  private headers(token: string, extra?: HeadersInit): HeadersInit {
    return {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'x-github-api-version': GITHUB_API_VERSION,
      ...(extra as Record<string, string> | undefined),
    };
  }
}

interface GithubDestination {
  owner: string;
  repo: string;
}

function resolveDestination(
  config: GitHubConnectorConfig,
  requested: Record<string, string>,
): GithubDestination {
  const owner = requested.owner || config.defaultOwner;
  const repo = requested.repo || config.defaultRepo;
  if (!owner || !repo) throw new Error('GitHub work item creation requires an owner and repo');
  return { owner, repo };
}

export function githubWorkItemMarker(workItemId: string): string {
  return `<!-- provon-work-item:${encodeURIComponent(workItemId)} -->`;
}

function repoPath(destination: GithubDestination): string {
  return `${encodeURIComponent(destination.owner)}/${encodeURIComponent(destination.repo)}`;
}

function issueNumberFromKey(externalKey: string | null): string | null {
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
