import type { LinearConnectorConfig } from '../../connectors/types.js';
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

const LINEAR_GRAPHQL_URL = 'https://api.linear.app/graphql';

interface LinearIssue {
  id: string;
  identifier: string;
  url: string;
  description?: string | null;
  updatedAt?: string | null;
  state?: {
    id?: string | null;
    name?: string | null;
    type?: string | null;
  } | null;
}

export class LinearFindingWorkItemAdapter implements FindingWorkItemAdapter {
  readonly provider = 'linear' as const;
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
    const marker = linearWorkItemMarker(request.handoffId);
    const data = await this.graphql<{
      team?: { issues?: { nodes?: LinearIssue[] } | null } | null;
    }>(
      credential.token,
      `query ProvonLinearRecovery($teamId: String!) {
        team(id: $teamId) {
          issues(first: 100) {
            nodes { id identifier url description updatedAt state { id name type } }
          }
        }
      }`,
      { teamId: destination.teamId },
    );
    const issue = data.team?.issues?.nodes?.find((item) => item.description?.includes(marker));
    return issue ? snapshot(destination, issue) : null;
  }

  async create(
    projectId: string,
    request: FindingHandoffRequest,
  ): Promise<ExternalFindingWorkItemSnapshot> {
    const credential = await this.credentials.load(projectId, this.provider);
    const destination = resolveDestination(credential.config, request.destination);
    const data = await this.graphql<{
      issueCreate?: { success?: boolean; issue?: LinearIssue | null } | null;
    }>(
      credential.token,
      `mutation ProvonIssueCreate($input: IssueCreateInput!) {
        issueCreate(input: $input) {
          success
          issue { id identifier url description updatedAt state { id name type } }
        }
      }`,
      {
        input: {
          teamId: destination.teamId,
          ...(destination.projectId ? { projectId: destination.projectId } : {}),
          title: request.title,
          description: appendMarker(request.body, linearWorkItemMarker(request.handoffId)),
        },
      },
    );
    const issue = data.issueCreate?.issue;
    if (!data.issueCreate?.success || !issue) {
      throw new Error('Linear issue creation did not return an issue');
    }
    return snapshot(destination, issue);
  }

  async fetch(
    projectId: string,
    workItem: FindingWorkItem,
  ): Promise<ExternalFindingWorkItemSnapshot | null> {
    if (!workItem.externalId) return null;
    const credential = await this.credentials.load(projectId, this.provider);
    const destination = resolveDestination(credential.config, workItem.destination);
    const data = await this.graphql<{ issue?: LinearIssue | null }>(
      credential.token,
      `query ProvonIssueStatus($issueId: String!) {
        issue(id: $issueId) {
          id identifier url description updatedAt state { id name type }
        }
      }`,
      { issueId: workItem.externalId },
    );
    return data.issue ? snapshot(destination, data.issue) : null;
  }

  private async graphql<T>(
    token: string,
    query: string,
    variables: Record<string, unknown>,
  ): Promise<T> {
    const response = await this.fetchImpl(LINEAR_GRAPHQL_URL, {
      method: 'POST',
      headers: {
        authorization: token,
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query, variables }),
    });
    const body = (await response.json().catch(() => null)) as {
      data?: T;
      errors?: Array<{ message?: string }>;
    } | null;
    const message = body?.errors
      ?.map((error) => error.message)
      .filter(Boolean)
      .join('; ');
    if (!response.ok || !body?.data || message) {
      throw new Error(
        `Linear GraphQL request failed with status ${response.status}${message ? `: ${message}` : ''}`,
      );
    }
    return body.data;
  }
}

export function linearWorkItemMarker(workItemId: string): string {
  return `<!-- provon-work-item:${encodeURIComponent(workItemId)} -->`;
}

function resolveDestination(
  config: LinearConnectorConfig,
  requested: Record<string, string>,
): { teamId: string; projectId: string } {
  const teamId = requested.teamId || config.defaultTeamId;
  const projectId = requested.projectId || config.defaultProjectId;
  if (!teamId) throw new Error('Linear work item creation requires a team');
  return { teamId, projectId };
}

function snapshot(
  destination: { teamId: string; projectId: string },
  issue: LinearIssue,
): ExternalFindingWorkItemSnapshot {
  const stateType = issue.state?.type?.trim().toLowerCase() ?? '';
  const status =
    stateType === 'completed'
      ? 'done'
      : stateType === 'canceled'
        ? 'canceled'
        : stateType === 'started'
          ? 'doing'
          : stateType
            ? 'todo'
            : 'unknown';
  return {
    destination,
    externalId: issue.id,
    externalKey: issue.identifier,
    url: issue.url,
    status,
    nativeStatusId: issue.state?.id ?? null,
    nativeStatusName: issue.state?.name ?? null,
    remoteUpdatedAt: timestamp(issue.updatedAt),
    verification: 'unverified',
  };
}

function appendMarker(body: string, marker: string): string {
  const trimmed = body.trimEnd();
  return trimmed ? `${trimmed}\n\n${marker}` : marker;
}

function timestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}
