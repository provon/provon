import { describe, expect, it, vi } from 'vitest';

import type { DiagnosticDispatchOutcome, DiagnosticTask } from '@provon/api/diagnostics/tasks';
import type { DiagnosticRunTask, DiagnosticBackfillTask } from '@provon/api/diagnostics/tasks';
import { DiagnosticRunRecord } from '@provon/api/diagnostics/run-record';
import type { ConversationEvidenceQueryService } from '@provon/observability/conversation/evidence-query-service';
import type { ConversationEvidenceSnapshotMaterializer } from '@provon/observability/conversation/evidence-snapshot';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import {
  type ConversationDiagnose,
  type ConversationDiagnosisResult,
} from '@provon/diagnostics/conversation-diagnosis';
import { emptyReviewAudit } from '@provon/diagnostics/conversation-diagnosis/audit';
import {
  BUILTIN_DIAGNOSTIC_RULES,
  hashBuiltinDiagnosticRuleId,
  type DiagnosticRule,
  type DiagnosticRuleStore,
} from '@provon/diagnostics/rules/definitions';
import {
  DiagnosticDiscoveryError,
  DiagnosticRuleService,
  DiagnosticRuleEnqueuer,
  DiagnosisInsufficientCreditsError,
  PRODUCTION_DIAGNOSTIC_REVIEW_TIMEOUT_MS,
  validateDiagnosticRuleConfiguration,
  type DiagnosisCreditsGate,
} from './diagnostic-rule-service.js';
import type {
  FindingCandidate,
  FindingObservationRelationCandidate,
} from '@provon/diagnostics/types';
import type { Finding } from '@provon/diagnostics/findings/finding';
import type { FindingStore } from '@provon/diagnostics/findings/store';

const TEST_PROJECT_ID = 'protest';

const projectId: string = TEST_PROJECT_ID;

describe('DiagnosticRuleService', () => {
  it('schedules one conversation-scoped runtime job for all enabled rules', async () => {
    const dispatch = vi.fn(async (_job: DiagnosticTask) => ({ scheduled: true }));
    const rules = [sampleRule(0), sampleRule(1)];
    const service = createService({
      dispatch,
      rules,
      conversationRefsForTraces: vi.fn(async () => [
        {
          traceId: 'trace-1',
          conversationId: 'conversation-1',
          startedAt: 100,
          lastActivityAt: 200,
        },
      ]),
    });

    await expect(
      service.enqueueAutomaticRunsForTraces(projectId, {
        traceIds: ['trace-1'],
        now: 50,
      }),
    ).resolves.toEqual({ matchedConversations: 1, runsCreated: 1 });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'diagnostic.rule',
        projectId: projectId,
        conversationId: 'conversation-1',
        ruleIds: rules.map((rule) => rule.id).sort(),
        evidenceSnapshotRef: expect.stringContaining('/conversation-evidence-snapshots/'),
        evidenceSnapshotRevision: expect.stringMatching(/^ober/),
        activityWatermark: 200,
        origin: 'automatic',
        createdAt: 50,
      }),
    );
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('loads evidence and prepares diagnostics once for a batched rule job', async () => {
    const diagnose = vi.fn(async () => diagnosisResult([]));
    const rules = [sampleRule(0), sampleRule(1)];
    const evidence = conversationEvidence();
    const loadOrMaterialize = vi.fn(async () => trajectory());
    const service = createService({
      rules,
      conversationEvidence: evidence,
      evidenceSnapshots: {
        loadOrMaterialize,
      } as unknown as ConversationEvidenceSnapshotMaterializer,
      diagnose: diagnose as unknown as ConversationDiagnose<string>,
    });

    await expect(
      service.processJob({ ...analysisJob(), ruleIds: rules.map((rule) => rule.id) }),
    ).resolves.toMatchObject({ status: 'completed', findingsRecorded: 0 });

    expect(evidence.conversationTrajectoryEvidence).not.toHaveBeenCalled();
    expect(loadOrMaterialize).toHaveBeenCalledWith(
      projectId,
      expect.objectContaining({ conversationId: 'conversation-1' }),
      { ref: 'snapshot-ref-1', revision: 'activity-revision-1' },
    );
    expect(diagnose).toHaveBeenCalledTimes(1);
  });

  it('records promoted candidates with the latest analysis evidence', async () => {
    const recordFindingAnalysis = vi.fn(async () => [persistedFinding()]);
    const service = createService({
      findingStore: { recordFindingAnalysis } as unknown as FindingStore,
      conversationEvidence: conversationEvidence(),
      evidenceSnapshots: {
        loadOrMaterialize: vi.fn(async () => trajectory()),
      } as unknown as ConversationEvidenceSnapshotMaterializer,
      diagnose: vi.fn(async () => diagnosisResult([findingCandidate()])),
    });

    await expect(service.processJob(analysisJob())).resolves.toEqual({
      status: 'completed',
      skipReason: null,
      findingsRecorded: 1,
    });
    expect(recordFindingAnalysis).toHaveBeenCalledWith(
      projectId,
      expect.objectContaining({
        conversationId: 'conversation-1',
        analysisRevision: 'activity-1',
        causalRelations: [],
        findings: [
          expect.objectContaining({
            observationFingerprint: 'finding-observation-fingerprint',
            finding: expect.objectContaining({
              clusterFingerprint: 'finding-cluster-fingerprint',
              analysisRevision: 'activity-1',
              evidenceSnapshotRevision: 'activity-revision-1',
              evidenceThroughMs: 200,
              detectedAt: 200,
              recordedAt: 300,
            }),
          }),
        ],
      }),
    );
  });

  it('passes promoted observation relations to the atomic persistence command', async () => {
    const root = findingCandidate({
      id: 'candidate-root',
      clusterFingerprint: 'cluster-root',
      observationFingerprint: 'observation-root',
      observationRole: 'root',
    });
    const symptom = findingCandidate({
      id: 'candidate-symptom',
      clusterFingerprint: 'cluster-symptom',
      observationFingerprint: 'observation-symptom',
      observationRole: 'symptom',
    });
    const relation: FindingObservationRelationCandidate = {
      rootObservationFingerprint: root.observationFingerprint,
      symptomObservationFingerprint: symptom.observationFingerprint,
      confidence: 0.88,
    };
    const recordFindingAnalysis = vi.fn(async () => [persistedFinding(), persistedFinding()]);
    const service = createService({
      findingStore: { recordFindingAnalysis } as unknown as FindingStore,
      conversationEvidence: conversationEvidence(),
      evidenceSnapshots: {
        loadOrMaterialize: vi.fn(async () => trajectory()),
      } as unknown as ConversationEvidenceSnapshotMaterializer,
      diagnose: vi.fn(async () => diagnosisResult([root, symptom], [relation])),
    });

    await service.processJob(analysisJob());

    expect(recordFindingAnalysis).toHaveBeenCalledWith(
      projectId,
      expect.objectContaining({
        conversationId: 'conversation-1',
        analysisRevision: 'activity-1',
        causalRelations: [relation],
        findings: [
          expect.objectContaining({ observationFingerprint: 'observation-root' }),
          expect.objectContaining({ observationFingerprint: 'observation-symptom' }),
        ],
      }),
    );
  });

  it('records one Finding when multiple rules promote the same candidate', async () => {
    const recordFindingAnalysis = vi.fn(async () => [persistedFinding()]);
    const rules = [sampleRule(0), sampleRule(1)];
    const service = createService({
      rules,
      findingStore: { recordFindingAnalysis } as unknown as FindingStore,
      conversationEvidence: conversationEvidence(),
      evidenceSnapshots: {
        loadOrMaterialize: vi.fn(async () => trajectory()),
      } as unknown as ConversationEvidenceSnapshotMaterializer,
      diagnose: vi.fn(async () => diagnosisResult([findingCandidate()])),
    });

    await service.processJob({
      ...analysisJob(),
      ruleIds: rules.map((rule) => rule.id),
    });

    expect(recordFindingAnalysis).toHaveBeenCalledTimes(1);
    expect(recordFindingAnalysis.mock.calls[0]![1].findings).toHaveLength(1);
  });

  it('does not publish a diagnostic safety Finding for a guardrail-owned trace', async () => {
    const recordFindingAnalysis = vi.fn(
      async (_projectId: string, input: { findings: unknown[] }) =>
        input.findings.map(() => persistedFinding()),
    );
    const guardCandidate = findingCandidate({
      categoryKey: 'safety-policy-block',
      rootCauseLocation: { traceId: 'trace-1' } as FindingCandidate['rootCauseLocation'],
    });
    const service = createService({
      findingStore: { recordFindingAnalysis } as unknown as FindingStore,
      conversationEvidence: conversationEvidence(),
      evidenceSnapshots: {
        loadOrMaterialize: vi.fn(async () => trajectory()),
      } as unknown as ConversationEvidenceSnapshotMaterializer,
      diagnose: vi.fn(async () => diagnosisResult([guardCandidate])),
      guardrailTraceOwnership: vi.fn(async () => new Set(['trace-1'])),
    });

    await expect(service.processJob(analysisJob())).resolves.toMatchObject({
      status: 'completed',
      findingsRecorded: 0,
    });
    expect(recordFindingAnalysis).toHaveBeenCalledTimes(1);
    expect(recordFindingAnalysis.mock.calls[0]![1].findings).toHaveLength(0);
  });

  it('submits latest conversation diagnostics without loading evidence, calling models or recording findings', async () => {
    const dispatch = vi.fn(async (_job: DiagnosticTask) => ({ scheduled: true }));
    const diagnose = vi.fn(async () => diagnosisResult([]));
    const record = vi.fn(async () => undefined);
    const listConversationActivities = vi.fn(async () => ({
      items: [conversationActivity()],
      nextCursor: null,
    }));
    const service = createService({ dispatch, diagnose, record, listConversationActivities });
    const result = await service.discoverLatestFindings(projectId);
    expect(result).toMatchObject({
      conversationId: 'conversation-1',
      enabledRules: 1,
      runsCreated: 1,
      runId: expect.any(String),
      revision: expect.any(String),
    });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        kind: 'diagnostic.rule',
        origin: 'on_demand',
        conversationId: 'conversation-1',
        revision: result.revision,
        id: result.runId,
        availableAt: 300,
      }),
    );
    expect(diagnose).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(listConversationActivities).toHaveBeenCalledWith(
      projectId,
      { startMs: 0, endMs: 301 },
      { limit: 1 },
    );
  });

  it('reports when discovery has no recent conversation to analyze', async () => {
    const service = createService();

    await expect(service.discoverLatestFindings(projectId)).rejects.toEqual(
      expect.objectContaining<Partial<DiagnosticDiscoveryError>>({
        code: 'conversation_not_found',
      }),
    );
  });

  it('records skipped execution history before loading conversation evidence when no rule is enabled', async () => {
    const record = vi.fn(async () => undefined);
    const conversationActivity = vi.fn();
    const service = createService({
      listEnabledRules: vi.fn(async () => []),
      record,
      conversationActivity,
    });
    const job = analysisJob();

    await expect(service.processJob(job, 2)).resolves.toEqual({
      status: 'skipped',
      skipReason: 'rule_disabled',
      findingsRecorded: 0,
    });
    expect(conversationActivity).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        job,
        attempt: 2,
        status: 'skipped',
        traceIds: ['trace-1'],
        skipReason: 'rule_disabled',
      }),
    );
  });

  it('queues backfill control work and processes one page at a time', async () => {
    const dispatch = vi.fn(async (_job: DiagnosticTask) => ({ scheduled: true }));
    const listConversationActivities = vi.fn().mockResolvedValueOnce({
      items: [conversationActivity()],
      nextCursor: { lastActivityAt: 200, conversationId: 'conversation-1' },
    });
    const service = createService({
      dispatch,
      listConversationActivities,
    });

    const accepted = await service.enqueueBackfill(projectId, sampleRule().id, {
      startMs: 0,
      endMs: 1_000,
      maxConversations: 100,
      idempotencyKey: 'request-1',
    });
    expect(accepted).toMatchObject({ scheduled: true, maxConversations: 100 });
    expect(listConversationActivities).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        kind: 'diagnostic.backfill',
        backfillId: accepted.backfillRequestId,
        page: 0,
      }),
    );
    const backfillJob = dispatch.mock.calls[0]![0] as DiagnosticBackfillTask;
    await expect(service.processBackfillPage(backfillJob)).resolves.toEqual({
      scannedConversations: 1,
      runsCreated: 1,
      completionReason: null,
    });
    expect(dispatch).toHaveBeenCalledTimes(3);
    expect(dispatch).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        kind: 'diagnostic.rule',
        conversationId: 'conversation-1',
        origin: 'backfill',
      }),
    );
    expect(dispatch).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        kind: 'diagnostic.backfill',
        page: 1,
        cursor: { lastActivityAt: 200, conversationId: 'conversation-1' },
      }),
    );
  });

  it('records failures and rethrows for queue retry', async () => {
    const record = vi.fn(async () => undefined);
    const service = createService({
      record,
      listEnabledRules: vi.fn(async () => {
        throw new Error('rule store unavailable');
      }),
    });
    const job = analysisJob();

    await expect(service.processJob(job, 3)).rejects.toThrow('rule store unavailable');
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        job,
        attempt: 3,
        status: 'failed',
        traceIds: ['trace-1'],
        errorMessage: 'rule store unavailable',
      }),
    );
  });

  describe('diagnosis credits gate', () => {
    it('rejects on-demand enqueue with 402 before dispatching a job when the gate says unavailable', async () => {
      const dispatch = vi.fn(async (_job: DiagnosticTask) => ({ scheduled: true }));
      const gate: DiagnosisCreditsGate = {
        assertAvailable: vi.fn(async () => {
          throw new DiagnosisInsufficientCreditsError();
        }),
      };
      const service = createService({ dispatch, creditsGate: gate });

      await expect(
        service.enqueueOnDemandRuns(projectId, {
          conversationId: 'conversation-1',
          lastActivityAt: 200,
        }),
      ).rejects.toBeInstanceOf(DiagnosisInsufficientCreditsError);
      expect(dispatch).not.toHaveBeenCalled();
      expect(gate.assertAvailable).toHaveBeenCalledWith({ projectId });
    });

    it('dispatches the job when the gate reports available', async () => {
      const dispatch = vi.fn(async (_job: DiagnosticTask) => ({ scheduled: true }));
      const gate: DiagnosisCreditsGate = { assertAvailable: vi.fn(async () => undefined) };
      const service = createService({ dispatch, creditsGate: gate });

      await expect(
        service.enqueueOnDemandRuns(projectId, {
          conversationId: 'conversation-1',
          lastActivityAt: 200,
        }),
      ).resolves.toMatchObject({
        enabledRules: 1,
        runsCreated: 1,
        revision: expect.any(String),
        runId: expect.any(String),
      });
      expect(gate.assertAvailable).toHaveBeenCalledWith({ projectId });
      expect(dispatch).toHaveBeenCalledTimes(1);
    });

    it('blocks discovery submission before dispatching when the gate says unavailable', async () => {
      const diagnose = vi.fn(async () => diagnosisResult([]));
      const gate: DiagnosisCreditsGate = {
        assertAvailable: vi.fn(async () => {
          throw new DiagnosisInsufficientCreditsError();
        }),
      };
      const activity = conversationActivity();
      const service = createService({
        diagnose: diagnose as unknown as ConversationDiagnose<string>,
        listConversationActivities: vi.fn(async () => ({ items: [activity], nextCursor: null })),
        creditsGate: gate,
      });

      await expect(service.discoverLatestFindings(projectId)).rejects.toBeInstanceOf(
        DiagnosisInsufficientCreditsError,
      );
      expect(diagnose).not.toHaveBeenCalled();
    });

    it('rejects an on-demand run for a conversation without observed evidence', async () => {
      const dispatch = vi.fn(async (_job: DiagnosticTask) => ({ scheduled: true }));
      const service = createService({
        dispatch,
        conversationActivity: vi.fn(async () => null),
      });

      await expect(
        service.enqueueOnDemandRuns(projectId, {
          conversationId: 'missing-conversation',
          lastActivityAt: 200,
        }),
      ).rejects.toEqual(
        expect.objectContaining<Partial<DiagnosticDiscoveryError>>({
          code: 'conversation_not_found',
        }),
      );
      expect(dispatch).not.toHaveBeenCalled();
    });
  });

  describe('settled conversation enqueue', () => {
    it('uses observed activity watermark and trace ids without client timing', async () => {
      const activity = conversationActivity();
      const activityLookup = vi.fn(async () => activity);
      const dispatch = vi.fn(async (_job: DiagnosticTask) => ({ scheduled: true }));
      const service = createService({ dispatch, conversationActivity: activityLookup });

      const result = await service.enqueueSettledRun(projectId, {
        conversationId: 'conversation-1',
      });

      expect(result).toMatchObject({
        conversationId: 'conversation-1',
        runId: expect.any(String),
        revision: expect.any(String),
        runsCreated: 1,
      });
      expect(activityLookup).toHaveBeenCalledWith(projectId, 'conversation-1');
      // The resolved activity must be reused for enqueue instead of queried twice.
      expect(activityLookup).toHaveBeenCalledTimes(1);
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0]![0]).toMatchObject({
        conversationId: 'conversation-1',
        traceIds: ['trace-1'],
        activityWatermark: activity.lastActivityAt,
        origin: 'on_demand',
      });
    });

    it('rejects settlement before evidence is visible', async () => {
      const dispatch = vi.fn(async (_job: DiagnosticTask) => ({ scheduled: true }));
      const service = createService({
        dispatch,
        conversationActivity: vi.fn(async () => null),
      });

      await expect(
        service.enqueueSettledRun(projectId, { conversationId: 'missing-conversation' }),
      ).rejects.toEqual(
        expect.objectContaining<Partial<DiagnosticDiscoveryError>>({
          code: 'conversation_not_found',
        }),
      );
      expect(dispatch).not.toHaveBeenCalled();
    });
  });
});

describe('DiagnosticRuleEnqueuer run query', () => {
  function enqueuer(
    progress: {
      status: 'pending' | 'in_progress' | 'failed' | 'superseded';
      error: string | null;
    } | null,
    runs: unknown[] = [],
  ) {
    const status = vi.fn(async () => progress);
    const listAnalysisRuns = vi.fn(async () => ({ runs, counts: {} }));
    const getFinding = vi.fn(async () => persistedFinding());
    const service = new DiagnosticRuleEnqueuer({
      store: {} as DiagnosticRuleStore,
      conversationEvidence: {} as ConversationEvidenceQueryService,
      jobDispatcher: { dispatch: async () => ({ scheduled: true }), status },
      analysisRunHistory: {
        listAnalysisRuns,
      } as unknown as import('@provon/observability/analysis/run-history').AnalysisRunHistory,
      findingQueryStore: { getFinding },
    });
    return { service, status, listAnalysisRuns, getFinding };
  }

  it.each(['pending', 'in_progress', 'failed'] as const)(
    'uses coordinator %s before terminal telemetry',
    async (state) => {
      const { service, status, listAnalysisRuns } = enqueuer({
        status: state,
        error: state === 'failed' ? 'provider failed' : null,
      });
      expect(await service.getRun(projectId, 'conversation', 'revision')).toMatchObject({
        status: state,
        outcome: null,
        findings: [],
      });
      expect(status).toHaveBeenCalledOnce();
      expect(listAnalysisRuns).not.toHaveBeenCalled();
    },
  );

  it('keeps absent or not-yet-visible telemetry pending instead of calling it clean', async () => {
    const { service } = enqueuer(null);
    expect(await service.getRun(projectId, 'conversation', 'revision')).toMatchObject({
      status: 'pending',
      outcome: null,
    });
  });

  it('queries exact job identity and hydrates only completed-run finding references', async () => {
    const { service, listAnalysisRuns, getFinding } = enqueuer(null, [
      { status: 'completed', resultCount: 1, attributes: { 'finding.ids': '["find-1"]' } },
    ]);
    const result = await service.getRun(projectId, 'conversation', 'revision');
    expect(result).toMatchObject({
      status: 'completed',
      outcome: 'findings_found',
      findings: [persistedFinding()],
    });
    expect(listAnalysisRuns).toHaveBeenCalledExactlyOnceWith(projectId, {
      jobKind: 'diagnostic.rule',
      jobId: result.runId,
      limit: 1,
    });
    expect(getFinding).toHaveBeenCalledExactlyOnceWith(projectId, 'find-1');
  });

  it('reports skipped execution and never fabricates no_findings', async () => {
    const { service } = enqueuer(null, [
      { status: 'skipped', skipReason: 'trajectory_missing', attributes: {} },
    ]);
    expect(await service.getRun(projectId, 'conversation', 'revision')).toMatchObject({
      status: 'skipped',
      outcome: null,
      error: 'trajectory_missing',
    });
  });

  it('reads an already completed revision even while a newer revision is pending', async () => {
    const { service } = enqueuer({ status: 'superseded', error: null }, [
      { status: 'completed', resultCount: 0, attributes: {} },
    ]);
    expect(await service.getRun(projectId, 'conversation', 'revision')).toMatchObject({
      status: 'completed',
      outcome: 'no_findings',
    });
  });

  it('reuses a completed manual revision without dispatching another model review', async () => {
    const rule = sampleRule();
    const dispatch = vi.fn(async () => ({ scheduled: true }));
    const listAnalysisRuns = vi.fn(async () => ({ runs: [{ status: 'completed' }], counts: {} }));
    const service = new DiagnosticRuleEnqueuer({
      store: {
        ensureProject: async () => undefined,
        listEnabledRules: async () => [rule],
        getRule: async () => rule,
      } as unknown as DiagnosticRuleStore,
      conversationEvidence: {
        conversationActivity: async () => conversationActivity(),
      } as unknown as ConversationEvidenceQueryService,
      jobDispatcher: { dispatch, status: async () => null },
      analysisRunHistory: {
        listAnalysisRuns,
      } as unknown as import('@provon/observability/analysis/run-history').AnalysisRunHistory,
    });
    const result = await service.enqueueOnDemandRuns(projectId, {
      conversationId: 'conversation',
      lastActivityAt: 100,
      traceIds: ['trace'],
    });
    expect(result).toMatchObject({
      runsCreated: 0,
      runId: expect.any(String),
      revision: expect.any(String),
    });
    expect(listAnalysisRuns).toHaveBeenCalledExactlyOnceWith(projectId, {
      jobKind: 'diagnostic.rule',
      jobId: result.runId,
      limit: 1,
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('rejects a missing revision before querying', async () => {
    const { service, status } = enqueuer(null);
    await expect(service.getRun(projectId, 'conversation', '')).rejects.toThrow('revision');
    expect(status).not.toHaveBeenCalled();
  });
});

describe('validateDiagnosticRuleConfiguration', () => {
  it('rejects invalid confidence', () => {
    expect(() =>
      validateDiagnosticRuleConfiguration({
        keywords: [],
        minSignalScore: 1.1,
        minDiagnosticConfidence: 0.5,
        reviewerDiscoveryPolicy: 'whole_trajectory',
        reviewModel: null,
        signalOverrides: {},
      }),
    ).toThrow('Minimum signal score must be between 0 and 1.');
  });

  it.each(['auto', 'conditional'])(
    'rejects a %s reviewer discovery policy',
    (reviewerDiscoveryPolicy) => {
      expect(() =>
        validateDiagnosticRuleConfiguration({
          keywords: [],
          minSignalScore: 0.5,
          minDiagnosticConfidence: 0.5,
          reviewerDiscoveryPolicy: reviewerDiscoveryPolicy as never,
          reviewModel: null,
          signalOverrides: {},
        }),
      ).toThrow(
        'configuration.reviewerDiscoveryPolicy must be one of: candidates_only, whole_trajectory.',
      );
    },
  );
});

describe('production reviewer discovery policy defaults & fail-closed funnel exposure', () => {
  it('rejects the legacy offline "none" discovery policy on the production PATCH path', async () => {
    const service = createService();
    await expect(
      service.updateRuleConfiguration(projectId, sampleRule().id, {
        ...sampleRule().configuration,
        reviewerDiscoveryPolicy: 'none' as never,
      }),
    ).rejects.toThrow(
      /configuration.reviewerDiscoveryPolicy must be one of: candidates_only, whole_trajectory\./,
    );
  });

  it('keeps candidates_only as the built-in production default', () => {
    expect(sampleRule().configuration.reviewerDiscoveryPolicy).toBe('candidates_only');
  });

  it('injects a nonzero production review timeout so a hung reviewer never blocks forever', async () => {
    const seenTimeouts: Array<number | undefined> = [];
    const service = createService({
      conversationEvidence: conversationEvidence(),
      listConversationActivities: vi.fn(async () => ({
        items: [conversationActivity()],
        nextCursor: null,
      })),
      diagnose: vi.fn(async (input: { options?: { reviewTimeoutMs?: number } }) => {
        seenTimeouts.push(input.options?.reviewTimeoutMs);
        return diagnosisResult([]);
      }),
    });

    await service.processJob(analysisJob());

    expect(seenTimeouts.length).toBeGreaterThan(0);
    expect(seenTimeouts.every((value) => typeof value === 'number' && value! > 0)).toBe(true);
    expect(seenTimeouts).toContain(PRODUCTION_DIAGNOSTIC_REVIEW_TIMEOUT_MS);
  });

  it('exposes the funnel (failure audit) even when fail-closed review publishes no findings', async () => {
    // A diagnosis that detected a candidate but failed closed (no reviewer wired):
    // findings are empty, yet the audit counters must survive.
    const failedResult = diagnosisResult([]);
    failedResult.signalAssessments = [
      {
        signal: { id: 'signal-1', categoryKey: 'plan_step_not_executed' },
        decision: { kind: 'withhold', reason: 'model_review_unavailable' },
        observationRole: 'independent',
        rootSignalId: null,
      } as unknown as ConversationDiagnosisResult['signalAssessments'][number],
    ];
    failedResult.reviewError = 'model_review_unavailable';
    // Mirror the real review-stage audit for a missing-reviewer fail-closed:
    // the candidate reached the bundle, no model adjudicated it, and the hard
    // failure counter is retained even though nothing published.
    failedResult.reviewAudit = {
      ...failedResult.reviewAudit,
      candidatesDiscovered: 1,
      candidatesSentToReview: 1,
      failures: 1,
      abstained: 1,
      failureKinds: { ...failedResult.reviewAudit.failureKinds, missing_reviewer: 1 },
    };

    const record = vi.fn(async () => undefined);
    const service = createService({
      record,
      conversationEvidence: conversationEvidence(),
      listConversationActivities: vi.fn(async () => ({
        items: [conversationActivity()],
        nextCursor: null,
      })),
      diagnose: vi.fn(async () => failedResult),
    });

    const result = await service.processJob(analysisJob());
    expect(result).toEqual({ status: 'completed', skipReason: null, findingsRecorded: 0 });
    // The funnel must reach production telemetry span attributes, not be dropped.
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'completed',
        resultCount: 0,
        attributes: expect.objectContaining({
          'diagnostics.rule_candidate_count': expect.any(Number),
          'diagnostics.published_finding_count': 0,
          'diagnostics.failure_count': expect.any(Number),
        }),
      }),
    );
  });
});

describe('DiagnosticRuleService execution guards', () => {
  it('skips superseded automatic work before materializing evidence', async () => {
    const loadOrMaterialize = vi.fn(async () => trajectory());
    const record = vi.fn(async () => undefined);
    const evidence = conversationEvidence();
    vi.mocked(evidence.conversationActivity).mockResolvedValue({
      ...conversationActivity(),
      lastActivityAt: 201,
    });
    const service = createService({
      conversationEvidence: evidence,
      record,
      evidenceSnapshots: {
        loadOrMaterialize,
      } as unknown as ConversationEvidenceSnapshotMaterializer,
    });
    await expect(service.processJob(analysisJob(), 2)).resolves.toMatchObject({
      status: 'skipped',
      skipReason: 'activity_superseded',
    });
    expect(loadOrMaterialize).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ analysisPerformed: false, attempt: 2 }),
    );
  });

  it.each(['backfill', 'on_demand'] as const)(
    'does not suppress %s work because newer activity exists',
    async (origin) => {
      const evidence = conversationEvidence();
      vi.mocked(evidence.conversationActivity).mockResolvedValue({
        ...conversationActivity(),
        lastActivityAt: 201,
      });
      const diagnose = vi.fn(async () => diagnosisResult([]));
      const service = createService({ conversationEvidence: evidence, diagnose });
      await expect(service.processJob({ ...analysisJob(), origin })).resolves.toMatchObject({
        status: 'completed',
      });
      expect(diagnose).toHaveBeenCalledOnce();
    },
  );

  it('skips unavailable evidence without marking a diagnosis performed', async () => {
    const record = vi.fn(async () => undefined);
    const service = createService({
      conversationEvidence: conversationEvidence(),
      record,
      evidenceSnapshots: {
        loadOrMaterialize: vi.fn(async () => null),
      } as unknown as ConversationEvidenceSnapshotMaterializer,
    });
    await expect(service.processJob(analysisJob())).resolves.toMatchObject({
      status: 'skipped',
      skipReason: 'trajectory_missing',
    });
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ analysisPerformed: false }));
  });

  it('records performed diagnosis even when keyword filtering skips publication', async () => {
    const record = vi.fn(async () => undefined);
    const rule = sampleRule();
    rule.configuration = { ...rule.configuration, keywords: ['unmatched-keyword'] };
    const service = createService({
      rules: [rule],
      conversationEvidence: conversationEvidence(),
      record,
    });
    await expect(service.processJob(analysisJob())).resolves.toMatchObject({ status: 'skipped' });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ analysisPerformed: true, resultCount: 0 }),
    );
  });

  it('records failed evidence loading and rethrows for retry', async () => {
    const record = vi.fn(async () => undefined);
    const service = createService({
      conversationEvidence: conversationEvidence(),
      record,
      evidenceSnapshots: {
        loadOrMaterialize: vi.fn(async () => {
          throw new Error('snapshot unavailable');
        }),
      } as unknown as ConversationEvidenceSnapshotMaterializer,
    });
    await expect(service.processJob(analysisJob())).rejects.toThrow('snapshot unavailable');
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        analysisPerformed: false,
        errorMessage: 'snapshot unavailable',
      }),
    );
  });
});

function createService(
  input: {
    dispatch?: (job: DiagnosticTask) => Promise<DiagnosticDispatchOutcome>;
    record?: (input: DiagnosticRunRecord) => Promise<void>;
    listEnabledRules?: ReturnType<typeof vi.fn>;
    conversationRefsForTraces?: ReturnType<typeof vi.fn>;
    listConversationActivities?: ReturnType<typeof vi.fn>;
    conversationActivity?: ReturnType<typeof vi.fn>;
    conversationEvidence?: ConversationEvidenceQueryService;
    evidenceSnapshots?: ConversationEvidenceSnapshotMaterializer;
    diagnose?: ConversationDiagnose<string>;
    findingStore?: FindingStore;
    rules?: DiagnosticRule[];
    creditsGate?: DiagnosisCreditsGate;
    guardrailTraceOwnership?: (
      projectId: string,
      traceIds: readonly string[],
    ) => Promise<ReadonlySet<string>>;
  } = {},
): DiagnosticRuleService {
  const rules = input.rules ?? [sampleRule()];
  const store = {
    ensureProject: vi.fn(async () => undefined),
    listEnabledRules: input.listEnabledRules ?? vi.fn(async () => rules),
    getRule: vi.fn(async () => rules[0] ?? null),
  } as unknown as DiagnosticRuleStore;
  const findingStore =
    input.findingStore ??
    ({
      recordFindingAnalysis: vi.fn(async () => []),
      upsertFinding: vi.fn(async () => persistedFinding()),
      getFinding: vi.fn(async () => null),
      listFindings: vi.fn(async () => ({ items: [], limit: 100, nextCursor: null })),
      getFindingStats: vi.fn(async () => ({ start_ms: 0, end_ms: 1, bucket_ms: 1, buckets: [] })),
      updateFinding: vi.fn(async () => null),
      replaceCausalRelations: vi.fn(async () => undefined),
      listCurrentCausalRelations: vi.fn(async () => []),
      getReviewHistory: vi.fn(async () => []),
    } satisfies FindingStore);
  return new DiagnosticRuleService({
    store,
    findingStore,
    diagnose:
      input.diagnose ??
      (vi.fn(async () => diagnosisResult([])) as unknown as ConversationDiagnose<string>),
    conversationEvidence:
      input.conversationEvidence ??
      ({
        conversationRefsForTraces: input.conversationRefsForTraces ?? vi.fn(async () => []),
        listConversationActivities:
          input.listConversationActivities ?? vi.fn(async () => ({ items: [], nextCursor: null })),
        conversationActivity:
          input.conversationActivity ?? vi.fn(async () => conversationActivity()),
        conversationTrajectoryEvidence: vi.fn(async () => [trajectory()]),
      } as unknown as ConversationEvidenceQueryService),
    ...(input.evidenceSnapshots ? { evidenceSnapshots: input.evidenceSnapshots } : {}),
    jobDispatcher: {
      dispatch: input.dispatch ?? (async (_job) => ({ scheduled: true })),
    },
    runTelemetry: {
      record: input.record ?? (async (_input) => undefined),
    },
    ...(input.creditsGate ? { creditsGate: input.creditsGate } : {}),
    ...(input.guardrailTraceOwnership
      ? { guardrailTraceOwnership: input.guardrailTraceOwnership }
      : {}),
    clock: () => 300,
  });
}

function sampleRule(index = 0): DiagnosticRule {
  const definition = BUILTIN_DIAGNOSTIC_RULES[index]!;
  return {
    id: hashBuiltinDiagnosticRuleId(projectId, definition.key),
    key: definition.key,
    name: definition.name,
    description: definition.description,
    status: 'enabled',
    categoryKeys: definition.categoryKeys,
    configuration: definition.defaultConfiguration,
  };
}

function findingCandidate(overrides: Partial<FindingCandidate> = {}): FindingCandidate {
  return {
    id: 'candidate-1',
    severity: 'high',
    score: 0.9,
    confidence: 0.9,
    title: 'Finding title',
    summary: 'Finding summary',
    rootCauseSummary: 'Root cause',
    suggestedFix: 'Fix it',
    rootCauseLocation: null,
    categoryKey: 'runtime_error',
    signalSignature: 'runtime_error',
    clusterFingerprint: 'finding-cluster-fingerprint',
    observationFingerprint: 'finding-observation-fingerprint',
    observationRole: 'independent',
    evidence: [],
    window: { startMs: 100, endMs: 200, conversationIds: ['conversation-1'] },
    metadata: {},
    // A promoted finding candidate is a published conclusion; the funnel counts
    // published findings by this authoritative status (leads are non-scored).
    status: 'confirmed',
    displayRank: 0,
    admissionSource: 'deterministic',
    ...overrides,
  };
}

function diagnosisResult(
  candidates: FindingCandidate[],
  causalRelations: FindingObservationRelationCandidate[] = [],
): ConversationDiagnosisResult {
  return {
    diagnosisInputHash: 'diagnosis-input-1',
    outcome: candidates.length > 0 ? 'failed' : 'success',
    confidence: candidates.length > 0 ? 0.9 : 0,
    rootCauseFindingId: null,
    reviewerRefs: [],
    usedCachedReview: false,
    usedModelReview: false,
    reviewError: null,
    reviewAbstentions: 0,
    reviewRequests: [],
    reviewAudit: emptyReviewAudit(),
    reviewMetadata: {},
    profile: 'reviewed-diagnosis',
    discoveredCandidateCount: 0,
    causalRelations,
    signalAssessments: [],
    findings: candidates,
    conversation: {
      version: 'diagnostic-trajectory-v1',
      conversationId: 'conversation-1',
      traceIds: ['trace-1'],
      startedAt: 100,
      finishedAt: 200,
      traceCount: 1,
      stepCount: 0,
      totalCostUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      goal: null,
      finalAnswer: null,
      terminalState: 'completed',
      goalEventIndex: null,
      finalAnswerEventIndex: null,
      events: [],
      coverage: {
        messageCount: 0,
        sampledStepCount: 0,
        totalStepCount: 0,
        omittedStepCount: 0,
        omittedSegments: [],
        risk: {
          omittedFinalAnswer: false,
          omittedError: false,
          omittedToolResult: false,
          omittedHandoff: false,
          omittedMutation: false,
          omittedVerification: false,
        },
      },
      metadata: {},
    },
  };
}

function persistedFinding(): Finding {
  return {
    id: 'find-1',
    title: 'Finding title',
    summary: 'Finding summary',
    evidenceRefs: [],
    confidence: 0.9,
    rootCauseSummary: 'Root cause',
    suggestedFix: 'Fix it',
    metadata: {},
    createdAt: 300,
    updatedAt: 300,
    severity: 'high',
    reviewStatus: 'unreviewed',
    resolutionStatus: 'unresolved',
    clusterFingerprint: 'finding-cluster-fingerprint',
    fingerprintVersion: 'finding-cluster-v1',
    score: 0.9,
    firstSeenAt: 300,
    lastSeenAt: 300,
    conversationOccurrences: [],
    diagnosticAnchor: null,
    evidenceWindow: { startMs: 100, endMs: 200, conversationIds: ['conversation-1'] },
    analysisRevision: 'activity-1',
    evidenceSnapshotRevision: 'activity-revision-1',
    evidenceThroughMs: 200,
    reviewedAt: null,
    resolvedAt: null,
    regressedAt: null,
  };
}

function conversationEvidence(): ConversationEvidenceQueryService {
  return {
    conversationRefsForTraces: vi.fn(async () => []),
    listConversationActivities: vi.fn(async () => ({ items: [], nextCursor: null })),
    conversationActivity: vi.fn(async () => conversationActivity()),
    conversationTrajectoryEvidence: vi.fn(async () => [trajectory()]),
  };
}

function trajectory(): ConversationTrajectoryEvidence {
  return {
    version: 'conversation-trajectory-v2',
    conversationId: 'conversation-1',
    traceIds: ['trace-1'],
    rootEventIds: [],
    startedAt: 100,
    finishedAt: 200,
    events: [],
    goal: null,
    terminal: { state: 'completed', finalAnswer: null },
    coverage: {
      sampledEventCount: 0,
      totalEventCount: 0,
      omittedEventCount: 0,
      omittedSegments: [],
      risk: {
        omittedFinalAnswer: false,
        omittedError: false,
        omittedToolResult: false,
        omittedHandoff: false,
        omittedMutation: false,
        omittedVerification: false,
      },
    },
    totals: { traceCount: 1, totalCostUsd: 0, inputTokens: 0, outputTokens: 0 },
    metadata: {},
  };
}

function conversationActivity() {
  return {
    conversationId: 'conversation-1',
    firstActivityAt: 100,
    lastActivityAt: 200,
    traceCount: 1,
    sampleTraceIds: ['trace-1'],
  };
}

function analysisJob(): DiagnosticRunTask {
  return {
    kind: 'diagnostic.rule',

    id: 'diagnostic-job-1',
    scopeKey: 'diagnostic-scope-1',
    revision: 'activity-1',
    projectId: projectId,
    ruleIds: [sampleRule().id],
    conversationId: 'conversation-1',
    traceIds: ['trace-1'],
    evidenceSnapshotRef: 'snapshot-ref-1',
    evidenceSnapshotRevision: 'activity-revision-1',
    activityWatermark: 200,
    origin: 'automatic',
    availableAt: 200,
    createdAt: 100,
  };
}
