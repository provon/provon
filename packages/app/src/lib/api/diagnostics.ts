import type { ApiClient } from './client';
import type {
  FindingListItemWithWorkItem,
  FindingView,
  FindingWithWorkItem,
  FindingWorkItemSyncResponse,
} from '@provon/diagnostics/findings/views';
import type {
  FindingFilterCounts,
  FindingQueue,
  FindingTracker,
  UpdateFindingInput,
} from '@provon/diagnostics/findings/store';
import type { FindingStage } from '@provon/diagnostics/taxonomy/finding-types';
import type { FindingStats } from '@provon/diagnostics/findings/stats';
import { defaultTimeRange } from '@provon/observability/time-range';
import type { FindingSeverity } from '@provon/diagnostics/types';
import type { FindingWorkItemProvider } from '@provon/diagnostics/work-items';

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

export type FindingDiscoveryResult = Omit<
  import('@provon/api/diagnostics/diagnostic-rule-service').DiagnosticRunResult,
  'findings'
> & { findings: FindingView[] };
export type DiagnosticRunSubmission =
  import('@provon/api/diagnostics/diagnostic-rule-service').DiagnosticRunSubmission;

export function discoverLatestFindings(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<DiagnosticRunSubmission> {
  return client.post('/diagnostics/findings/discover', {}, undefined, { signal });
}

export function getDiagnosticRun(
  client: ApiClient,
  conversationId: string,
  revision: string,
  signal?: AbortSignal,
): Promise<FindingDiscoveryResult> {
  return client.get(
    `/diagnostics/analysis-runs/${encodeURIComponent(conversationId)}`,
    { revision },
    { signal },
  );
}

export async function waitForDiagnosticRun(
  client: ApiClient,
  submission: DiagnosticRunSubmission,
  signal?: AbortSignal,
): Promise<FindingDiscoveryResult> {
  if (!submission.revision || !submission.runId)
    throw new Error('Enable a diagnostic rule before finding issues.');
  const deadline = Date.now() + 5 * 60_000;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const run = await getDiagnosticRun(
      client,
      submission.conversationId,
      submission.revision,
      signal,
    );
    if (run.status === 'completed') return run;
    if (run.status === 'failed' || run.status === 'skipped' || run.status === 'superseded')
      throw new Error(run.error ?? `Diagnostic run ${run.status}.`);
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(signal?.reason ?? new Error('Diagnosis waiting cancelled.'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, 1500);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }
  throw new Error(
    'Diagnosis is still running. Check Findings later; the background task was not cancelled.',
  );
}

export function listFindings(
  client: ApiClient,
  params: ListFindingsParams = {},
): Promise<FindingPageResponse> {
  return client.get<FindingPageResponse>('/diagnostics/findings', {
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
  return client.get<FindingFilterCounts>('/diagnostics/findings/counts', {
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
  return client.get<FindingWithWorkItem>(`/diagnostics/findings/${encodeURIComponent(findingId)}`);
}

export interface GetFindingStatsParams extends Omit<ListFindingsParams, 'limit' | 'cursor'> {
  /** Wire-level range: relative token (for example `6h`/`24h`/`7d`) or custom `"<startMs>-<endMs>"`. */
  range?: string;
}

export function getFindingStats(
  client: ApiClient,
  params: GetFindingStatsParams = {},
): Promise<FindingStats> {
  return client.get<FindingStats>('/diagnostics/findings/stats', {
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
    `/diagnostics/findings/${encodeURIComponent(findingId)}`,
    input,
  );
}

export function startFindingHandoff(
  client: ApiClient,
  findingId: string,
  input: { provider: FindingWorkItemProvider; destination?: Record<string, string> },
): Promise<FindingWithWorkItem> {
  return client.post<FindingWithWorkItem>(
    `/diagnostics/findings/${encodeURIComponent(findingId)}/handoffs`,
    input,
  );
}

export function syncFindingWorkItem(
  client: ApiClient,
  findingId: string,
  workItemId: string,
): Promise<FindingWorkItemSyncResponse> {
  return client.post<FindingWorkItemSyncResponse>(
    `/diagnostics/findings/${encodeURIComponent(findingId)}/work-items/${encodeURIComponent(workItemId)}/sync`,
    {},
  );
}

export function retryFindingHandoff(
  client: ApiClient,
  findingId: string,
  handoffId: string,
): Promise<FindingWithWorkItem> {
  return client.post<FindingWithWorkItem>(
    `/diagnostics/findings/${encodeURIComponent(findingId)}/handoffs/${encodeURIComponent(handoffId)}/retry`,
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
    `/diagnostics/findings/${encodeURIComponent(findingId)}/work-items/${encodeURIComponent(workItemId)}/replacements`,
    input,
  );
}

export function abandonFindingHandoff(
  client: ApiClient,
  findingId: string,
  handoffId: string,
): Promise<FindingWithWorkItem> {
  return client.post<FindingWithWorkItem>(
    `/diagnostics/findings/${encodeURIComponent(findingId)}/handoffs/${encodeURIComponent(handoffId)}/abandon`,
    {},
  );
}

export function enqueueDiagnosticRuleBackfill(
  client: ApiClient,
  ruleId: string,
  input: { startMs: number; endMs: number; maxConversations?: number },
): Promise<{
  backfillRequestId: string;
  scheduled: boolean;
  maxConversations: number;
}> {
  return client.post(`/diagnostics/rules/${encodeURIComponent(ruleId)}/backfill-requests`, input);
}

export interface DiagnosticDryRunMessage {
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
}

export interface DiagnosticRuleDryRunObservation {
  categoryKey: string;
  findingType: string;
  status: 'published' | 'withheld';
  gateReason: string | null;
  severity: string | null;
  title: string | null;
  detail: string | null;
}

export interface DiagnosticRuleDryRunResult {
  ruleId: string;
  categoryKeys: string[];
  deterministic: true;
  totals: { published: number; withheld: number; cues: number };
  observations: DiagnosticRuleDryRunObservation[];
}

/**
 * Synchronous deterministic signal preview for one diagnostic rule over a
 * hand-written sample. Runs detectors only: no model review, no persistence.
 */
export function runDiagnosticRuleDryRun(
  client: ApiClient,
  ruleId: string,
  messages: DiagnosticDryRunMessage[],
): Promise<DiagnosticRuleDryRunResult> {
  return client.post(`/diagnostics/rules/${encodeURIComponent(ruleId)}/dry-run`, { messages });
}

export function enqueueDiagnosticAnalysisForConversation(
  client: ApiClient,
  input: {
    conversationId: string;
    lastActivityAt: number;
    traceIds?: string[];
  },
): Promise<DiagnosticRunSubmission> {
  return client.post('/diagnostics/analysis-runs', input);
}
