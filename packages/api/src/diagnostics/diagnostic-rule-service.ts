import { normalizeIds } from '@provon/api/diagnostics/tasks';
import {
  hashDiagnosticRunJobId,
  hashDiagnosticRunScopeKey,
  hashDiagnosticBackfillRequestId,
  createDiagnosticBackfillRequestKey,
  hashAnalysisRevisionKey,
  hashDiagnosticRuleSetRevision,
  hashPersistedFindingId,
} from '@provon/diagnostics/identities';
import { stableStringify } from '@provon/telemetry-schema';
import type { DiagnosticTaskDispatcher } from '@provon/api/diagnostics/tasks';
import type { AnalysisRunHistory } from '@provon/observability/analysis/run-history';
import type { DiagnosticBackfillStore } from '@provon/diagnostics/rules/backfills';
import type { DiagnosticRunRecorder } from './run-record.js';
import {
  scheduleDiagnosticConversations,
  scanDiagnosticBackfillPage,
  conversationActivitySnapshotKey,
} from './scheduling.js';
import {
  createDiagnosticBackfillTask,
  createDiagnosticRunTask,
  continueDiagnosticBackfill,
  type DiagnosticBackfillTask,
  type DiagnosticRunTask,
} from '@provon/api/diagnostics/tasks';
import {
  conversationEvidenceSnapshotRef,
  conversationEvidenceSnapshotRevision,
  type ConversationEvidenceSnapshotMaterializer,
} from '@provon/observability/conversation/evidence-snapshot';
import {
  conversationTrajectoryEvidenceForActivity,
  type ConversationEvidenceQueryService,
} from '@provon/observability/conversation/evidence-query-service';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import {
  CONVERSATION_DIAGNOSIS_POLICY_VERSION,
  type ConversationDiagnose,
} from '@provon/diagnostics/conversation-diagnosis';
import {
  diagnosisFunnelTelemetryAttributes,
  summarizeDiagnosisFunnel,
  type DiagnosisStageCounters,
} from '@provon/diagnostics/conversation-diagnosis/telemetry';
import {
  DiagnosticRuleConfigurationConflictError,
  executeDiagnosticRules,
  partitionFindingsByRecordingPolicy,
  traceOnlyCategoryKeys,
} from '@provon/diagnostics/rules/execution';
import {
  normalizeDiagnosticRuleConfiguration,
  type DiagnosticRule,
  type DiagnosticRuleConfiguration,
  type DiagnosticAnalysisOrigin,
  type DiagnosticRuleSkipReason,
  type DiagnosticRuleStatus,
} from '@provon/diagnostics/rules/definitions';
import { REVIEWER_DISCOVERY_POLICIES } from '@provon/diagnostics/review/coverage';
import type { DiagnosticRuleStore } from '@provon/diagnostics/rules/store';
import type { Finding } from '@provon/diagnostics/findings/finding';
import type { FindingStore } from '@provon/diagnostics/findings/store';
import {
  FINDING_CLUSTER_FINGERPRINT_VERSION,
  FINDING_SEVERITIES,
  type FindingCandidate,
  type FindingObservationRelationCandidate,
} from '@provon/diagnostics/types';

const MAX_KEYWORDS = 100;
const MAX_KEYWORD_LENGTH = 200;
const DEFAULT_BACKFILL_MAX_CONVERSATIONS = 10_000;
const MAX_BACKFILL_MAX_CONVERSATIONS = 100_000;
const DEFAULT_DISCOVERY_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Hard ceiling for a single model review call in production. Without this the
 * diagnosis would wait on a hung reviewer indefinitely. Aligned with the gateway
 * request timeout (60s). Overridable only in tests; production composition
 * always uses this value.
 */
export const PRODUCTION_DIAGNOSTIC_REVIEW_TIMEOUT_MS = 60_000;

/**
 * Construction options for the enqueue/scheduling half of diagnostic rules.
 *
 * The enqueuer only reads rule configuration, scans trace ids for matched
 * conversations and dispatches analysis jobs through the job dispatcher. It
 * never calls a model, persists findings, or materializes evidence snapshots.
 * That is the responsibility of {@link DiagnosticRuleService}, which extends
 * this type with execution-only dependencies.
 */
export interface DiagnosticRuleEnqueueOptions {
  store: DiagnosticRuleStore;
  conversationEvidence: ConversationEvidenceQueryService;
  jobDispatcher: DiagnosticTaskDispatcher;
  backfillStore?: DiagnosticBackfillStore;
  inactivityDelayMs?: number;
  clock?: () => number;
  analysisRunHistory?: AnalysisRunHistory;
  findingQueryStore?: Pick<FindingStore, 'getFinding'>;
  /**
   * Optional pre-enqueue admission gate for `diagnosis` runs. When supplied,
   * a diagnosis run is rejected before a job is dispatched when the injected composition
   * denies capacity for the project. Composition owns how it resolves the
   * project and records neutral usage facts independently;
   * this service only calls it.
   */
  creditsGate?: DiagnosisCreditsGate;
}

/**
 * Thrown by {@link DiagnosisCreditsGate} when the injected composition denies a
 * diagnosis (finding analysis) run. Mapped to HTTP 402 by the diagnostics
 * error-response layer.
 */
export class DiagnosisInsufficientCreditsError extends Error {
  readonly status = 402;
  readonly code = 'diagnosis_insufficient_credits';
  constructor() {
    super('Finding analysis capacity is unavailable for this project right now.');
    this.name = 'DiagnosisInsufficientCreditsError';
  }
}

export interface DiagnosisCreditsGate {
  /** Resolve the org for `projectId` and verify it can cover one diagnosis run. */
  assertAvailable(input: { projectId: string }): Promise<void>;
}

export interface DiagnosticRuleServiceOptions extends DiagnosticRuleEnqueueOptions {
  runTelemetry: DiagnosticRunRecorder;
  findingStore: FindingStore;
  diagnose: ConversationDiagnose<string>;
  evidenceSnapshots?: ConversationEvidenceSnapshotMaterializer;
  /** Test override only. Production uses {@link PRODUCTION_DIAGNOSTIC_REVIEW_TIMEOUT_MS}. */
  diagnosticReviewTimeoutMs?: number;
  /**
   * Resolve trace ids owned by finding-publishing guardrail Rules. The guardrail
   * recorder is the single authority for those decisions; diagnostic
   * `safety-policy-block` candidates on the same traces are suppressed to avoid
   * the same rule producing two Findings.
   */
  guardrailTraceOwnership?: (
    projectId: string,
    traceIds: readonly string[],
  ) => Promise<ReadonlySet<string>>;
}

export interface DiagnosticRuleJobProcessingResult {
  status: 'completed' | 'skipped';
  skipReason: DiagnosticRuleSkipReason | null;
  findingsRecorded: number;
}

export interface DiagnosticRuleBackfillResult {
  backfillRequestId: string;
  scheduled: boolean;
  maxConversations: number;
}

export interface AutomaticDiagnosticRuleEnqueueResult {
  matchedConversations: number;
  runsCreated: number;
}

export interface DiagnosticRunSubmission {
  conversationId: string;
  runId: string | null;
  revision: string | null;
  enabledRules: number;
  runsCreated: number;
}

export interface DiagnosticRunResult {
  conversationId: string;
  runId: string;
  revision: string;
  status: 'pending' | 'in_progress' | 'completed' | 'skipped' | 'failed' | 'superseded';
  outcome: 'findings_found' | 'no_findings' | null;
  findings: Finding[];
  diagnostics: Record<string, string | number | boolean>;
  error: string | null;
}

interface FindingDiagnosisContext {
  analysisRevision: string;
  evidenceSnapshotRevision: string;
  evidenceThroughMs: number;
  conversationId: string;
}

export class DiagnosticRuleEnqueuer {
  protected readonly opts: DiagnosticRuleEnqueueOptions;

  constructor(opts: DiagnosticRuleEnqueueOptions) {
    this.opts = opts;
  }

  async listRules(projectId: string): Promise<DiagnosticRule[]> {
    await this.opts.store.ensureProject(projectId);
    return this.opts.store.listRules(projectId);
  }

  async getRule(projectId: string, ruleId: string): Promise<DiagnosticRule | null> {
    await this.opts.store.ensureProject(projectId);
    return this.opts.store.getRule(projectId, ruleId);
  }

  async updateRuleConfiguration(
    projectId: string,
    ruleId: string,
    configuration: DiagnosticRuleConfiguration,
  ): Promise<DiagnosticRule | null> {
    validateDiagnosticRuleConfiguration(configuration);
    // Production Rules always run the reviewed-diagnosis pipeline; there is no
    // un-reviewed offline baseline to gate against here. The internal reviewer
    // discovery policy (`candidates_only` | `whole_trajectory`) is validated by
    // `validateDiagnosticRuleConfiguration`.
    return this.opts.store.updateRuleConfiguration(projectId, ruleId, {
      configuration: normalizeDiagnosticRuleConfiguration(configuration),
    });
  }

  async setRuleEnabled(
    projectId: string,
    ruleId: string,
    enabled: boolean,
  ): Promise<DiagnosticRule | null> {
    const status: DiagnosticRuleStatus = enabled ? 'enabled' : 'disabled';
    return this.opts.store.setRuleStatus(projectId, ruleId, status);
  }

  async enqueueAutomaticRunsForTraces(
    projectId: string,
    input: { traceIds: readonly string[]; now?: number },
  ): Promise<AutomaticDiagnosticRuleEnqueueResult> {
    const traceIds = normalizeIds(input.traceIds);
    await this.opts.store.ensureProject(projectId);
    if (traceIds.length === 0) {
      return { matchedConversations: 0, runsCreated: 0 };
    }

    const rules = await this.opts.store.listEnabledRules(projectId);
    if (rules.length === 0) return { matchedConversations: 0, runsCreated: 0 };

    const inactivityDelayMs = this.opts.inactivityDelayMs ?? 10 * 60 * 1000;
    return scheduleDiagnosticConversations({
      activity: this.opts.conversationEvidence,
      projectId,
      traceIds,
      inactivityDelayMs,
      ...(input.now !== undefined ? { now: input.now } : {}),
      enqueue: (activity) =>
        this.enqueueConversationRun(projectId, rules, {
          conversationId: activity.conversationId,
          lastActivityAt: activity.lastActivityAt,
          traceIds: activity.traceIds,
          activitySnapshotKey: activity.activitySnapshotKey,
          origin: 'automatic',
          availableAt: activity.availableAt,
          ...(activity.now !== undefined ? { now: activity.now } : {}),
        }),
    });
  }

  async discoverLatestFindings(projectId: string): Promise<DiagnosticRunSubmission> {
    const now = this.now();
    const page = await this.opts.conversationEvidence.listConversationActivities(
      projectId,
      { startMs: Math.max(0, now - DEFAULT_DISCOVERY_LOOKBACK_MS), endMs: now + 1 },
      { limit: 1 },
    );
    const activity = page.items[0];
    if (!activity)
      throw new DiagnosticDiscoveryError(
        'conversation_not_found',
        'No recent agent conversation was found. Run your agent once, then try again.',
      );
    return this.enqueueOnDemandRuns(projectId, {
      conversationId: activity.conversationId,
      lastActivityAt: activity.lastActivityAt,
      traceIds: activity.sampleTraceIds,
    });
  }

  async getRun(
    projectId: string,
    conversationId: string,
    revision: string,
  ): Promise<DiagnosticRunResult> {
    if (!conversationId.trim() || !revision.trim() || revision.length > 256)
      throw new DiagnosticRuleValidationError(
        'Conversation ID and diagnostic revision are required.',
      );
    const runId = hashDiagnosticRunJobId(projectId, conversationId, revision);
    const scopeKey = hashDiagnosticRunScopeKey(projectId, conversationId);
    const progress = await this.opts.jobDispatcher.status?.(scopeKey, revision);
    const base = {
      conversationId,
      runId,
      revision,
      outcome: null,
      findings: [],
      diagnostics: {},
      error: null,
    };
    if (progress && progress.status !== 'superseded')
      return { ...base, status: progress.status, error: progress.error };
    if (!this.opts.analysisRunHistory)
      throw new DiagnosticRuleValidationError('Diagnostic run queries are not configured.');
    const page = await this.opts.analysisRunHistory.listAnalysisRuns(projectId, {
      jobKind: 'diagnostic.rule',
      jobId: runId,
      limit: 1,
    });
    const run = page.runs[0];
    // Coordination is cleared only after durable run telemetry was written. Basin SQL can lag.
    if (!run) return { ...base, status: progress?.status ?? 'pending' };
    if (run.status !== 'completed')
      return {
        ...base,
        status: run.status,
        error: run.errorMessage ?? run.skipReason,
        diagnostics: run.attributes,
      };
    const findings: Finding[] = [];
    const rawIds = run.attributes['finding.ids'];
    if (typeof rawIds === 'string' && this.opts.findingQueryStore) {
      const ids: unknown = JSON.parse(rawIds);
      if (!Array.isArray(ids) || ids.length > 500 || ids.some((id) => typeof id !== 'string'))
        throw new DiagnosticRuleValidationError('Invalid diagnostic finding references.');
      for (const id of ids) {
        const finding = await this.opts.findingQueryStore.getFinding(projectId, id);
        if (finding) findings.push(finding);
      }
    }
    return {
      ...base,
      status: 'completed',
      outcome: run.resultCount > 0 ? 'findings_found' : 'no_findings',
      findings: findings.sort((a, b) => (b.score ?? 0) - (a.score ?? 0)),
      diagnostics: run.attributes,
    };
  }

  async enqueueOnDemandRuns(
    projectId: string,
    input: {
      conversationId: string;
      lastActivityAt: number;
      traceIds?: readonly string[];
    },
  ): Promise<DiagnosticRunSubmission> {
    const conversationId = input.conversationId.trim();
    if (!conversationId) throw new DiagnosticRuleValidationError('Conversation ID is required.');
    if (!Number.isFinite(input.lastActivityAt)) {
      throw new DiagnosticRuleValidationError('Conversation activity time is invalid.');
    }
    // On-demand runs are accepted only for conversations with observed evidence;
    // otherwise the request queues work that can never produce a result.
    await this.requireConversationActivity(projectId, conversationId);
    return this.enqueueResolvedOnDemandRun(projectId, conversationId, {
      lastActivityAt: input.lastActivityAt,
      traceIds: input.traceIds ?? [],
    });
  }

  async enqueueSettledRun(
    projectId: string,
    input: {
      conversationId: string;
      traceIds?: readonly string[];
    },
  ): Promise<DiagnosticRunSubmission> {
    const conversationId = input.conversationId.trim();
    if (!conversationId) throw new DiagnosticRuleValidationError('Conversation ID is required.');

    // The client reports settlement, not the authoritative activity watermark.
    // Resolve it from observed telemetry so clock skew cannot create a stale
    // revision or an unschedulable job.
    const activity = await this.requireConversationActivity(projectId, conversationId);
    return this.enqueueResolvedOnDemandRun(projectId, conversationId, {
      lastActivityAt: activity.lastActivityAt,
      traceIds:
        input.traceIds && input.traceIds.length > 0 ? input.traceIds : activity.sampleTraceIds,
    });
  }

  private async requireConversationActivity(projectId: string, conversationId: string) {
    const activity = await this.opts.conversationEvidence.conversationActivity(
      projectId,
      conversationId,
    );
    if (!activity) {
      throw new DiagnosticDiscoveryError(
        'conversation_not_found',
        'No traces were found for this conversation yet. Run the agent, then try again.',
      );
    }
    return activity;
  }

  private async enqueueResolvedOnDemandRun(
    projectId: string,
    conversationId: string,
    input: { lastActivityAt: number; traceIds: readonly string[] },
  ): Promise<DiagnosticRunSubmission> {
    await this.opts.store.ensureProject(projectId);
    const rules = await this.opts.store.listEnabledRules(projectId);
    if (rules.length === 0)
      return { conversationId, runId: null, revision: null, enabledRules: 0, runsCreated: 0 };
    const result = await this.enqueueConversationRun(projectId, rules, {
      conversationId,
      lastActivityAt: input.lastActivityAt,
      traceIds: input.traceIds,
      origin: 'on_demand',
      availableAt: this.now(),
    });
    return {
      conversationId,
      runId: result.runId,
      revision: result.revision,
      enabledRules: rules.length,
      runsCreated: result.created ? 1 : 0,
    };
  }

  async enqueueBackfill(
    projectId: string,
    ruleId: string,
    input: {
      startMs: number;
      endMs: number;
      maxConversations?: number;
      idempotencyKey?: string;
    },
  ): Promise<DiagnosticRuleBackfillResult> {
    assertWindow(input.startMs, input.endMs);
    await this.opts.store.ensureProject(projectId);
    const rule = await this.opts.store.getRule(projectId, ruleId);
    if (!rule) throw new DiagnosticRuleNotFoundError();
    if (rule.status !== 'enabled') {
      throw new DiagnosticRuleValidationError('Enable the rule before running a backfill.');
    }
    const maxConversations = normalizeBackfillMaxConversations(input.maxConversations);
    const requestKey = input.idempotencyKey?.trim() || createDiagnosticBackfillRequestKey();
    const backfillRequestId = hashDiagnosticBackfillRequestId(projectId, rule.id, requestKey);
    const now = this.now();
    await this.opts.backfillStore?.upsertBackfill(projectId, {
      id: backfillRequestId,
      ruleId: rule.id,
      startMs: input.startMs,
      endMs: input.endMs,
      maxConversations,
      createdAt: now,
    });
    const job = createDiagnosticBackfillTask({
      backfillId: backfillRequestId,
      projectId: projectId,
      ruleId: rule.id,
      startMs: input.startMs,
      endMs: input.endMs,
      maxConversations,
      createdAt: now,
    });
    const result = await this.opts.jobDispatcher.dispatch(job);
    return {
      backfillRequestId,
      scheduled: result.scheduled,
      maxConversations,
    };
  }

  async processBackfillPage(
    job: DiagnosticBackfillTask,
    _attempt = 1,
  ): Promise<{
    scannedConversations: number;
    runsCreated: number;
    completionReason: 'source_exhausted' | 'budget_exhausted' | null;
  }> {
    try {
      return await this.processBackfillPageInternal(job);
    } catch (error) {
      await this.opts.backfillStore?.failBackfill(
        job.projectId,
        job.backfillId,
        error instanceof Error ? error.message : String(error),
        this.now(),
      );
      throw error;
    }
  }

  private async processBackfillPageInternal(job: DiagnosticBackfillTask): Promise<{
    scannedConversations: number;
    runsCreated: number;
    completionReason: 'source_exhausted' | 'budget_exhausted' | null;
  }> {
    await this.opts.store.ensureProject(job.projectId);
    const rule = await this.opts.store.getRule(job.projectId, job.ruleId);
    if (!rule) throw new DiagnosticRuleNotFoundError();
    if (rule.status !== 'enabled') {
      throw new DiagnosticRuleValidationError('Enable the rule before running a backfill.');
    }
    const remainingConversations = Math.max(0, job.maxConversations - job.scannedConversations);
    const page = await scanDiagnosticBackfillPage({
      activity: this.opts.conversationEvidence,
      now: this.now(),
      projectId: job.projectId,
      window: job.window,
      cursor: job.cursor,
      remainingConversations,
      enqueue: (activity) =>
        this.enqueueConversationRun(job.projectId, [rule], {
          conversationId: activity.conversationId,
          lastActivityAt: activity.lastActivityAt,
          traceIds: activity.traceIds,
          activitySnapshotKey: activity.activitySnapshotKey,
          origin: 'backfill',
          backfillRequestId: job.backfillId,
          availableAt: activity.availableAt,
          now: activity.now,
        }),
    });
    const scannedConversations = job.scannedConversations + page.scannedConversations;
    const runsCreated = job.runsCreated + page.runsCreated;
    const progress = { scannedConversations, runsCreated, page: job.page };
    if (page.nextCursor && page.completionReason === null) {
      await this.opts.jobDispatcher.dispatch(
        continueDiagnosticBackfill(job, {
          cursor: page.nextCursor,
          scannedConversations,
          runsCreated,
          createdAt: this.now(),
        }),
      );
      await this.opts.backfillStore?.advanceBackfill(job.projectId, job.backfillId, progress);
    } else if (page.completionReason !== null) {
      await this.opts.backfillStore?.completeBackfill(
        job.projectId,
        job.backfillId,
        progress,
        this.now(),
      );
    }
    return { scannedConversations, runsCreated, completionReason: page.completionReason };
  }

  private async enqueueConversationRun(
    projectId: string,
    rules: readonly DiagnosticRule[],
    input: {
      conversationId: string;
      lastActivityAt: number;
      traceIds: readonly string[];
      activitySnapshotKey?: string;
      origin: DiagnosticAnalysisOrigin;
      backfillRequestId?: string;
      availableAt?: number;
      now?: number;
    },
  ): Promise<{ runId: string; revision: string; created: boolean }> {
    const now = input.now ?? this.now();
    // Optional availability gate injected by the deployment; the community
    // composition permits every diagnosis. Idempotency of any later debit is
    // owned by the metering recorder keyed on job.id.
    if (this.opts.creditsGate) {
      await this.opts.creditsGate.assertAvailable({ projectId });
    }
    const revision =
      input.activitySnapshotKey ??
      conversationActivitySnapshotKey({
        conversationId: input.conversationId,
        lastActivityAt: input.lastActivityAt,
        traceIds: input.traceIds,
      });
    const ruleIds = rules.map((rule) => rule.id);
    const ruleSetRevision = diagnosticRuleSetRevision(rules);
    const batchedRevision = hashAnalysisRevisionKey(
      revision,
      ruleSetRevision,
      CONVERSATION_DIAGNOSIS_POLICY_VERSION,
    );
    const evidenceSnapshotRevision = conversationEvidenceSnapshotRevision({
      conversationId: input.conversationId,
      activityWatermark: input.lastActivityAt,
    });
    const evidenceSnapshotRef = conversationEvidenceSnapshotRef({
      projectId,
      conversationId: input.conversationId,
      revision: evidenceSnapshotRevision,
      timeMs: input.lastActivityAt,
    });
    const job = createDiagnosticRunTask({
      projectId: projectId,
      ruleIds,
      conversationId: input.conversationId,
      traceIds: input.traceIds,
      revision: batchedRevision,
      evidenceSnapshotRef,
      evidenceSnapshotRevision,
      activityWatermark: input.lastActivityAt,
      origin: input.origin,
      ...(input.backfillRequestId ? { backfillId: input.backfillRequestId } : {}),
      availableAt: input.availableAt ?? input.lastActivityAt,
      createdAt: now,
    });
    if (input.origin === 'on_demand' && this.opts.analysisRunHistory) {
      const progress = await this.opts.jobDispatcher.status?.(job.scopeKey, job.revision);
      if (!progress || progress.status === 'superseded') {
        const page = await this.opts.analysisRunHistory.listAnalysisRuns(projectId, {
          jobKind: job.kind,
          jobId: job.id,
          limit: 1,
        });
        if (page.runs[0]?.status === 'completed')
          return { runId: job.id, revision: job.revision, created: false };
      }
    }
    const result = await this.opts.jobDispatcher.dispatch(job);
    return { runId: job.id, revision: job.revision, created: result.scheduled };
  }

  protected now(): number {
    return this.opts.clock?.() ?? Date.now();
  }
}

/**
 * Full diagnostic rule service: enqueues automatic runs AND executes them,
 * calling the model reviewer, materializing evidence snapshots and recording
 * promoted findings. Only background diagnosis consumers execute this service;
 * API discovery submits through DiagnosticRuleEnqueuer.
 */
export class DiagnosticRuleService extends DiagnosticRuleEnqueuer {
  declare protected readonly opts: DiagnosticRuleServiceOptions;

  constructor(opts: DiagnosticRuleServiceOptions) {
    super(opts);
  }

  async processJob(
    job: DiagnosticRunTask,
    attempt = 1,
  ): Promise<DiagnosticRuleJobProcessingResult> {
    const startedAt = this.now();
    let traceIds = normalizeIds(job.traceIds);
    try {
      await this.opts.store.ensureProject(job.projectId);
      const requested = new Set(job.ruleIds);
      const rules = (await this.opts.store.listEnabledRules(job.projectId)).filter((rule) =>
        requested.has(rule.id),
      );
      const activity =
        rules.length === 0 && traceIds.length > 0
          ? null
          : await this.opts.conversationEvidence.conversationActivity(
              job.projectId,
              job.conversationId,
            );
      if (traceIds.length === 0) traceIds = normalizeIds(activity?.sampleTraceIds ?? []);
      const skipReason: DiagnosticRuleSkipReason | null =
        rules.length === 0
          ? 'rule_disabled'
          : !activity
            ? 'conversation_missing'
            : job.origin === 'automatic' && activity.lastActivityAt > job.activityWatermark
              ? 'activity_superseded'
              : null;
      let result: Awaited<ReturnType<DiagnosticRuleService['executeRules']>>;
      let analysisPerformed = false;
      if (skipReason || !activity) {
        if (skipReason === 'activity_superseded')
          traceIds = normalizeIds([...traceIds, ...(activity?.sampleTraceIds ?? [])]);
        result = { status: 'skipped', skipReason: skipReason ?? 'conversation_missing' };
      } else {
        const trajectory = this.opts.evidenceSnapshots
          ? await this.opts.evidenceSnapshots.loadOrMaterialize(job.projectId, activity, {
              ref: job.evidenceSnapshotRef,
              revision: job.evidenceSnapshotRevision,
            })
          : await conversationTrajectoryEvidenceForActivity(
              this.opts.conversationEvidence,
              job.projectId,
              activity,
            );
        if (!trajectory) {
          traceIds = normalizeIds([...traceIds, ...activity.sampleTraceIds]);
          result = { status: 'skipped', skipReason: 'trajectory_missing' };
        } else {
          traceIds = normalizeIds(trajectory.traceIds);
          result = await this.executeRules(job.projectId, rules, trajectory, {
            analysisRevision: job.revision,
            evidenceSnapshotRevision: job.evidenceSnapshotRevision,
            evidenceThroughMs: job.activityWatermark,
            conversationId: job.conversationId,
          });
          analysisPerformed = true;
        }
      }
      await this.opts.runTelemetry.record({
        job,
        attempt,
        startedAt,
        finishedAt: this.now(),
        status: result.status,
        traceIds,
        ...(result.status === 'completed'
          ? { resultCount: result.resultCount, attributes: result.attributes }
          : { skipReason: result.skipReason, resultCount: 0 }),
        analysisPerformed,
      });
      return {
        status: result.status,
        skipReason: result.status === 'completed' ? null : result.skipReason,
        findingsRecorded: result.status === 'completed' ? result.resultCount : 0,
      };
    } catch (error) {
      await this.opts.runTelemetry.record({
        job,
        attempt,
        startedAt,
        finishedAt: this.now(),
        status: 'failed',
        traceIds,
        errorMessage: error instanceof Error ? error.message : String(error),
        analysisPerformed: false,
      });
      throw error;
    }
  }

  private async executeRules(
    projectId: string,
    rules: readonly DiagnosticRule[],
    trajectory: ConversationTrajectoryEvidence,
    analysis: FindingDiagnosisContext,
  ): Promise<
    | {
        status: 'completed';
        resultCount: number;
        attributes: Record<string, number | boolean | string>;
      }
    | { status: 'skipped'; skipReason: DiagnosticRuleSkipReason }
  > {
    const execution = await this.diagnoseRules(projectId, rules, trajectory, analysis);
    return execution.status === 'completed'
      ? {
          status: 'completed',
          resultCount: execution.findings.length,
          attributes: {
            ...diagnosisFunnelTelemetryAttributes(execution.funnel),
            'finding.ids': JSON.stringify(execution.findings.map((finding) => finding.id)),
            'findings.suppressed_by_recording_policy': execution.suppressedByRecordingPolicy,
          },
        }
      : execution;
  }

  private async diagnoseRules(
    projectId: string,
    rules: readonly DiagnosticRule[],
    trajectory: ConversationTrajectoryEvidence,
    analysis: FindingDiagnosisContext,
  ): Promise<
    | {
        status: 'completed';
        findings: Finding[];
        funnel: DiagnosisStageCounters;
        suppressedByRecordingPolicy: number;
      }
    | { status: 'skipped'; skipReason: DiagnosticRuleSkipReason }
  > {
    let execution: Awaited<ReturnType<typeof executeDiagnosticRules>>;
    try {
      execution = await executeDiagnosticRules({
        rules,
        trajectory,
        diagnose: (input) =>
          this.opts.diagnose(
            {
              ...input,
              options: {
                ...input.options,
                // Production must never wait forever on a hung reviewer.
                reviewTimeoutMs:
                  this.opts.diagnosticReviewTimeoutMs ?? PRODUCTION_DIAGNOSTIC_REVIEW_TIMEOUT_MS,
              },
            },
            projectId,
          ),
      });
    } catch (error) {
      if (error instanceof DiagnosticRuleConfigurationConflictError) {
        throw new DiagnosticRuleValidationError(error.message);
      }
      throw error;
    }
    if (execution.status === 'skipped') {
      return { status: 'skipped', skipReason: execution.skipReason };
    }
    // Trace-only rules keep their detections in the retained trace/run
    // telemetry but must not publish Findings. Traces owned by a
    // finding-publishing guardrail Rule are likewise suppressed here so the
    // same guardrail decision is not reported by both dimensions.
    const traceOnlyCategories = traceOnlyCategoryKeys(rules);
    const guardrailOwnedTraces = this.opts.guardrailTraceOwnership
      ? await this.opts.guardrailTraceOwnership(projectId, trajectory.traceIds)
      : new Set<string>();
    const { published, suppressed } = partitionFindingsByRecordingPolicy(
      execution.findings,
      traceOnlyCategories,
      { guardrailOwnedTraces },
    );
    const findings = await this.recordPromotedFindings(
      projectId,
      published,
      execution.diagnosis.causalRelations,
      analysis,
    );
    return {
      status: 'completed',
      findings,
      funnel: summarizeDiagnosisFunnel(execution.diagnosis),
      suppressedByRecordingPolicy: suppressed.length,
    };
  }

  private async recordPromotedFindings(
    projectId: string,
    candidates: readonly FindingCandidate[],
    causalRelations: readonly FindingObservationRelationCandidate[],
    analysis: FindingDiagnosisContext,
  ): Promise<Finding[]> {
    const recordedAt = this.now();
    return this.opts.findingStore.recordFindingAnalysis(projectId, {
      conversationId: analysis.conversationId,
      analysisRevision: analysis.analysisRevision,
      findings: candidates.map((candidate) => {
        const traceId =
          candidate.rootCauseLocation?.traceId ??
          candidate.evidence.find((item) => item.location?.traceId)?.location?.traceId ??
          null;
        return {
          observationFingerprint: candidate.observationFingerprint,
          finding: {
            id: hashPersistedFindingId({
              projectId,
              clusterFingerprint: candidate.clusterFingerprint,
            }),
            clusterFingerprint: candidate.clusterFingerprint,
            fingerprintVersion: FINDING_CLUSTER_FINGERPRINT_VERSION,
            conversationId: analysis.conversationId,
            traceId,
            severity: candidate.severity,
            score: candidate.score,
            confidence: candidate.confidence,
            title: candidate.title,
            summary: candidate.summary,
            rootCauseSummary: candidate.rootCauseSummary,
            suggestedFix: candidate.suggestedFix,
            diagnosticAnchor: candidate.rootCauseLocation ?? null,
            evidenceRefs: candidate.evidence,
            evidenceWindow: candidate.window,
            metadata: candidate.metadata,
            categoryKey: candidate.categoryKey,
            admissionSource: candidate.admissionSource,
            analysisRevision: analysis.analysisRevision,
            evidenceSnapshotRevision: analysis.evidenceSnapshotRevision,
            evidenceThroughMs: analysis.evidenceThroughMs,
            detectedAt: candidate.window.endMs,
            recordedAt,
          },
        };
      }),
      causalRelations,
    });
  }
}

export class DiagnosticRuleValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DiagnosticRuleValidationError';
  }
}

export class DiagnosticDiscoveryError extends Error {
  constructor(
    readonly code: 'conversation_not_found' | 'conversation_not_ready',
    message: string,
  ) {
    super(message);
    this.name = 'DiagnosticDiscoveryError';
  }
}

export class DiagnosticRuleNotFoundError extends Error {
  constructor() {
    super('Diagnostic rule not found.');
    this.name = 'DiagnosticRuleNotFoundError';
  }
}

export function validateDiagnosticRuleConfiguration(
  configuration: DiagnosticRuleConfiguration,
): void {
  if (!Array.isArray(configuration.keywords)) {
    throw new DiagnosticRuleValidationError('Rule keywords must be an array.');
  }
  if (configuration.keywords.length > MAX_KEYWORDS) {
    throw new DiagnosticRuleValidationError(`A rule can have at most ${MAX_KEYWORDS} keywords.`);
  }
  if (
    configuration.keywords.some(
      (keyword) => typeof keyword !== 'string' || keyword.trim().length > MAX_KEYWORD_LENGTH,
    )
  ) {
    throw new DiagnosticRuleValidationError(
      `Each keyword must be a string no longer than ${MAX_KEYWORD_LENGTH} characters.`,
    );
  }
  if (
    !Number.isFinite(configuration.minSignalScore) ||
    configuration.minSignalScore < 0 ||
    configuration.minSignalScore > 1
  ) {
    throw new DiagnosticRuleValidationError('Minimum signal score must be between 0 and 1.');
  }
  if (
    !Number.isFinite(configuration.minDiagnosticConfidence) ||
    configuration.minDiagnosticConfidence < 0 ||
    configuration.minDiagnosticConfidence > 1
  ) {
    throw new DiagnosticRuleValidationError(
      'Minimum diagnostic confidence must be between 0 and 1.',
    );
  }
  if (
    configuration.reviewerDiscoveryPolicy === undefined ||
    !(REVIEWER_DISCOVERY_POLICIES as readonly string[]).includes(
      configuration.reviewerDiscoveryPolicy,
    )
  ) {
    throw new DiagnosticRuleValidationError(
      `configuration.reviewerDiscoveryPolicy must be one of: ${REVIEWER_DISCOVERY_POLICIES.join(', ')}.`,
    );
  }
  if (configuration.reviewModel !== null && typeof configuration.reviewModel !== 'string') {
    throw new DiagnosticRuleValidationError('Review model must be a string or null.');
  }
  if (!configuration.signalOverrides || typeof configuration.signalOverrides !== 'object') {
    throw new DiagnosticRuleValidationError('Signal overrides must be an object.');
  }
  for (const [kind, override] of Object.entries(configuration.signalOverrides)) {
    if (!override || typeof override !== 'object') {
      throw new DiagnosticRuleValidationError(`Signal override for "${kind}" must be an object.`);
    }
    if (override.enabled !== undefined && typeof override.enabled !== 'boolean') {
      throw new DiagnosticRuleValidationError(
        `Signal override for "${kind}".enabled must be a boolean.`,
      );
    }
    if (
      override.severity !== undefined &&
      !(FINDING_SEVERITIES as readonly string[]).includes(override.severity as string)
    ) {
      throw new DiagnosticRuleValidationError(
        `Signal override for "${kind}".severity must be one of: ${FINDING_SEVERITIES.join(', ')}.`,
      );
    }
  }
}

function assertWindow(startMs: number, endMs: number): void {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) {
    throw new DiagnosticRuleValidationError('startMs must be earlier than endMs.');
  }
}

export function diagnosticRuleSetRevision(rules: readonly DiagnosticRule[]): string {
  const normalizedRules = [...rules]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((rule) => ({
      id: rule.id,
      key: rule.key,
      status: rule.status,
      categoryKeys: [...rule.categoryKeys].sort(),
      configuration: normalizeDiagnosticRuleConfiguration(rule.configuration),
    }));
  return hashDiagnosticRuleSetRevision(stableStringify(normalizedRules));
}

function normalizeBackfillMaxConversations(value: number | undefined): number {
  const maxConversations = value ?? DEFAULT_BACKFILL_MAX_CONVERSATIONS;
  if (
    !Number.isInteger(maxConversations) ||
    maxConversations < 1 ||
    maxConversations > MAX_BACKFILL_MAX_CONVERSATIONS
  ) {
    throw new DiagnosticRuleValidationError(
      `Backfill maxConversations must be between 1 and ${MAX_BACKFILL_MAX_CONVERSATIONS}.`,
    );
  }
  return maxConversations;
}
