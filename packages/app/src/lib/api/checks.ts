import type { ApiClient } from './client';
import type {
  FindingListItemWithWorkItem,
  FindingWithWorkItem,
  FindingWorkItemSyncResponse,
} from '@provon/checks/findings/views';
import type {
  FindingFilterCounts,
  FindingQueue,
  FindingTracker,
  UpdateFindingInput,
} from '@provon/checks/findings/store';
import type { FindingStage } from '@provon/checks/taxonomy/finding-types';
import type { FindingStats } from '@provon/checks/findings/stats';
import { defaultTimeRange } from '@provon/observability/time-range';
import type { FindingSeverity } from '@provon/checks/types';
import type { FindingWorkItemProvider } from '@provon/checks/work-items';

export interface ListFindingsParams {
  queue?: FindingQueue;
  severity?: FindingSeverity[];
  stage?: FindingStage[];
  tracker?: FindingTracker[];
  searchText?: string;
  minConfidence?: number;
  lastSeenAfter?: number;
  lastSeenBefore?: number;
  limit?: number;
  cursor?: string;
}

export interface FindingPageResponse {
  findings: FindingListItemWithWorkItem[];
  pagination: {
    limit: number;
    nextCursor: string | null;
  };
}

export type CheckRunSubmission = import('@provon/api/checks/check-rule-service').CheckRunSubmission;

export function listFindings(
  client: ApiClient,
  params: ListFindingsParams = {},
): Promise<FindingPageResponse> {
  return client.get<FindingPageResponse>('/checks/findings', {
    queue: params.queue,
    severity: params.severity?.join(','),
    stage: params.stage?.join(','),
    tracker: params.tracker?.join(','),
    search: params.searchText,
    minConfidence: params.minConfidence,
    lastSeenAfter: params.lastSeenAfter,
    lastSeenBefore: params.lastSeenBefore,
    limit: params.limit,
    cursor: params.cursor,
  });
}

export function getFindingFilterCounts(
  client: ApiClient,
  params: Omit<ListFindingsParams, 'limit' | 'cursor'> = {},
): Promise<FindingFilterCounts> {
  return client.get<FindingFilterCounts>('/checks/findings/counts', {
    queue: params.queue,
    severity: params.severity?.join(','),
    stage: params.stage?.join(','),
    tracker: params.tracker?.join(','),
    search: params.searchText,
    minConfidence: params.minConfidence,
    lastSeenAfter: params.lastSeenAfter,
    lastSeenBefore: params.lastSeenBefore,
  });
}

export function getFinding(client: ApiClient, findingId: string): Promise<FindingWithWorkItem> {
  return client.get<FindingWithWorkItem>(`/checks/findings/${encodeURIComponent(findingId)}`);
}

export interface GetFindingStatsParams extends Omit<ListFindingsParams, 'limit' | 'cursor'> {
  /** Wire-level range: relative token (for example `6h`/`24h`/`7d`) or custom `"<startMs>-<endMs>"`. */
  range?: string;
}

export function getFindingStats(
  client: ApiClient,
  params: GetFindingStatsParams = {},
): Promise<FindingStats> {
  return client.get<FindingStats>('/checks/findings/stats', {
    range: params.range || defaultTimeRange,
    queue: params.queue,
    severity: params.severity?.join(','),
    stage: params.stage?.join(','),
    tracker: params.tracker?.join(','),
    search: params.searchText,
    minConfidence: params.minConfidence,
    lastSeenAfter: params.lastSeenAfter,
    lastSeenBefore: params.lastSeenBefore,
  });
}

export function updateFinding(
  client: ApiClient,
  findingId: string,
  input: UpdateFindingInput,
): Promise<FindingWithWorkItem> {
  return client.patch<FindingWithWorkItem>(
    `/checks/findings/${encodeURIComponent(findingId)}`,
    input,
  );
}

export function startFindingHandoff(
  client: ApiClient,
  findingId: string,
  input: { provider: FindingWorkItemProvider; destination?: Record<string, string> },
): Promise<FindingWithWorkItem> {
  return client.post<FindingWithWorkItem>(
    `/checks/findings/${encodeURIComponent(findingId)}/handoffs`,
    input,
  );
}

export function syncFindingWorkItem(
  client: ApiClient,
  findingId: string,
  workItemId: string,
): Promise<FindingWorkItemSyncResponse> {
  return client.post<FindingWorkItemSyncResponse>(
    `/checks/findings/${encodeURIComponent(findingId)}/work-items/${encodeURIComponent(workItemId)}/sync`,
    {},
  );
}

export function retryFindingHandoff(
  client: ApiClient,
  findingId: string,
  handoffId: string,
): Promise<FindingWithWorkItem> {
  return client.post<FindingWithWorkItem>(
    `/checks/findings/${encodeURIComponent(findingId)}/handoffs/${encodeURIComponent(handoffId)}/retry`,
    {},
  );
}

export function replaceFindingWorkItem(
  client: ApiClient,
  findingId: string,
  workItemId: string,
  input: { provider: FindingWorkItemProvider; destination?: Record<string, string> },
): Promise<FindingWithWorkItem> {
  return client.post<FindingWithWorkItem>(
    `/checks/findings/${encodeURIComponent(findingId)}/work-items/${encodeURIComponent(workItemId)}/replacements`,
    input,
  );
}

export function abandonFindingHandoff(
  client: ApiClient,
  findingId: string,
  handoffId: string,
): Promise<FindingWithWorkItem> {
  return client.post<FindingWithWorkItem>(
    `/checks/findings/${encodeURIComponent(findingId)}/handoffs/${encodeURIComponent(handoffId)}/abandon`,
    {},
  );
}

export function enqueueCheckRuleBackfill(
  client: ApiClient,
  ruleId: string,
  input: { startMs: number; endMs: number; maxConversations?: number },
): Promise<{
  backfillRequestId: string;
  scheduled: boolean;
  maxConversations: number;
}> {
  return client.post(`/checks/rules/${encodeURIComponent(ruleId)}/backfill-requests`, input);
}

export interface CheckDryRunMessage {
  role: 'user' | 'assistant' | 'tool' | 'system' | 'runtime_error';
  content: string;
}

export interface CheckRuleDryRunObservation {
  categoryKey: string;
  findingType: string;
  status: 'published' | 'withheld';
  gateReason: string | null;
  severity: string | null;
  title: string | null;
  detail: string | null;
}

export interface CheckRuleDryRunResult {
  ruleId: string;
  categoryKeys: string[];
  deterministic: true;
  totals: { published: number; withheld: number; cues: number };
  observations: CheckRuleDryRunObservation[];
}

/**
 * Synchronous deterministic signal preview for one check rule over a
 * hand-written sample. Runs detectors only: no model review, no persistence.
 */
export function runCheckRuleDryRun(
  client: ApiClient,
  ruleId: string,
  messages: CheckDryRunMessage[],
): Promise<CheckRuleDryRunResult> {
  return client.post(`/checks/rules/${encodeURIComponent(ruleId)}/dry-run`, { messages });
}

export function enqueueCheckAnalysisForConversation(
  client: ApiClient,
  input: {
    conversationId: string;
    lastActivityAt: number;
    traceIds?: string[];
  },
): Promise<CheckRunSubmission> {
  return client.post('/checks/analysis-runs', input);
}
