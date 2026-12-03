import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import {
  diagnoseConversation,
  type ConversationDiagnose,
} from '../../packages/diagnostics/src/diagnosis/index.ts';
import { createReviewCache } from '../../packages/diagnostics/src/diagnosis/review-cache.ts';
import { enrichTrajectoryEvidence } from '../../packages/observability/src/conversation/trajectory-enrichment.ts';
import { lexiconCueMatcher } from '../../packages/diagnostics/src/trajectory/cue-matcher.ts';
import {
  summarizeDiagnosisFunnel,
  sumDiagnosisFunnels,
  type DiagnosisStageCounters,
} from '../../packages/diagnostics/src/diagnosis/telemetry.ts';
import { builtinDiagnosticCatalog } from '../../packages/diagnostics/src/detectors/catalog.ts';
import type { ReviewInput } from '../../packages/diagnostics/src/review/review-request.ts';
import type { ReviewOutput } from '../../packages/diagnostics/src/review/review-response.ts';
import type {
  SignalReviewer,
  SignalVerdict,
} from '../../packages/diagnostics/src/review/schema.ts';
import { toTrajectory } from './trajectory-projection.js';
import { resolveEvaluationEnrichmentOptions } from './enrichment-defaults.js';
import {
  createAtdDetectorEnvironment,
  isCompleteCaseSelection,
  listSuiteCases,
  loadAtdCase,
  selectEvaluationCases,
} from './case-loader.js';
import {
  assertSubmissionRoundTrip,
  buildPredictedFinding,
  reloadSubmissionJsonl,
  serializeSubmissionJsonl,
  type AtdSubmissionEntry,
} from './submission-export.js';
import { runCasesIsolated, type CaseRunStats } from './case-execution.js';
import { buildLayeredReport, type LayeredReport } from './layered-report.js';
import { args, type MockReviewMode } from './args.js';
import { captureGoldSnapshot, type GoldSnapshot } from './gold-snapshot.js';
import { assertScorerPredictionTotal, runAtdScorer } from './scorer-client.js';
import { diagnosisCapabilities } from './diagnosis-capabilities.js';
import { BENCHMARK_PROJECT_ID, createModelSignalReviewer } from './reviewer.js';
import type { DiagnosisProfile } from '../../packages/diagnostics/src/diagnosis/diagnosis-profile.ts';

// External submission contract is v1; this internal metadata version is the v1
// artifact layout itself. No prior layout is read or migrated — there is no
// version-9 shim, alias, or compatibility branch.
const EVALUATION_METADATA_VERSION = 1;

/**
 * The effective input configuration for this run, recorded verbatim so a
 * reproduced artifact always knows which passes and collection adapters produced
 * it. This is Provon-side run configuration; it is distinct from the scorer's
 * own (versioned) match config, which is surfaced separately when the scorer
 * emits one.
 */
interface RunConfig {
  /** The passes this run executes, in order. */
  passes: readonly DiagnosisProfile[];
  /** Collection-adapter trajectory enrichment. */
  enrich: {
    enabled: boolean;
    /** Prose-delegation span synthesis on top of enrichment. */
    inferProseDelegation: boolean;
  };
  /**
   * Which review backend the reviewed pass used. Present ONLY when the run
   * actually executes the reviewed pass; a rule-signals run has no review layer
   * and emits neither `reviewModel` nor `useMockReview`.
   */
  reviewModel?: string;
  useMockReview?: boolean;
}

interface EvaluationMetadata {
  version: typeof EVALUATION_METADATA_VERSION;
  datasetDir: string;
  /** Suite token this run was scoped to (`smoke`, `all`, a path); null = full dataset. */
  suite: string | null;
  profile: DiagnosisProfile;
  capability: ReturnType<typeof diagnosisCapabilities>;
  gold: GoldSnapshot;
  /**
   * Provon-side run input configuration recorded verbatim. It records only
   * Provon's own inputs (passes, enrichment, review backend); the ATD match /
   * finding-match policy snapshot is NOT duplicated here — it is embedded
   * directly in the scorer score artifact, which owns reproducibility.
   */
  runConfig: RunConfig;
  /** Aggregated publication funnel across all cases in this pass. */
  funnel: DiagnosisStageCounters;
  /**
   * Per-case execution outcomes. A case is exactly one of succeeded / failed /
   * skipped; failed and skipped cases carry a verbatim reason so a broken case
   * is traceable in the artifact without discarding the rest of the round.
   */
  caseStats: CaseRunStats;
  /** Layered publication report (candidate/verified/lead/confirmed), when scored. */
  layered?: LayeredReport;
  cases: Record<
    string,
    {
      /** Execution outcome for this case. */
      status: 'succeeded' | 'failed' | 'skipped';
      /** Failure message or skip reason; null on success. */
      error: string | null;
      predictionKinds: string[];
      /** Root cause this case declared; present only when the pass can select one. */
      rootCauseFindingId?: string | null;
      /** Review bookkeeping; present only when the pass runs structured review. */
      review?: {
        used: boolean;
        cached: boolean;
        completed: boolean;
        error: string | null;
      };
      funnel?: DiagnosisStageCounters;
    }
  >;
}

/**
 * A run mode is the diagnosis profile plus the review backend label. The
 * deterministic baseline is `rule-signals`; the reviewed production pass is
 * `reviewed-diagnosis`. Profile tokens in logs/filenames are the profile
 * values, never the internal review coverage.
 */
interface RunMode {
  mode: DiagnosisProfile;
  reviewModel: string | null;
}

interface ModeArtifacts {
  submissionPath: string;
  metaPath: string;
  scorePath: string;
}

function artifactsFor(mode: DiagnosisProfile): ModeArtifacts {
  return {
    submissionPath: `${args.outputStem}.${mode}.jsonl`,
    metaPath: `${args.outputStem}.${mode}.meta.json`,
    scorePath: `${args.outputStem}.${mode}.score.json`,
  };
}

/**
 * Deterministic in-process reviewer for benchmark `--mock-review` runs: one
 * fixed disposition applied to every signal. It implements the production
 * `SignalReviewer` port directly; the package test fixture additionally covers
 * the reclassification disposition, which evaluation runs do not exercise.
 */
function createEvalMockReviewer(mode: MockReviewMode): SignalReviewer {
  const confirmed = mode === 'confirm-all';
  return {
    async evaluate(input: ReviewInput): Promise<ReviewOutput> {
      const verdicts: SignalVerdict[] = input.bundle.signals.map((signal) => ({
        signalId: signal.signalId,
        disposition: confirmed ? 'confirmed' : mode === 'reject-all' ? 'dismissed' : 'inconclusive',
        supportingFactIds: confirmed
          ? input.bundle.signalEvidenceLinks
              .filter((link) => link.signalId === signal.signalId)
              .map((link) => link.factId)
          : [],
        contradictingFactIds: [],
        causalRole: 'independent',
        parentSignalId: null,
        findingStatement: confirmed
          ? 'The cited facts establish the observed diagnostic issue.'
          : '',
        caseAssessment: confirmed ? 'supported_issue_present' : 'insufficient_information',
        evidence: {
          missingFactIds: [],
          normalExplanation: null,
          normalExplanationRuledOut: confirmed,
          evidenceSufficiency: confirmed ? 'sufficient' : 'insufficient',
        },
      }));
      return {
        verdicts,
        discoveries: [],
        reviewerRefs: ['eval-mock'],
        metadata: { mode },
      };
    },
  };
}

async function main(): Promise<void> {
  const startedAt = Date.now();
  const selection = {
    suite: args.suite,
    explicitCaseIds: args.explicitCaseIds,
    limit: args.limit,
  };
  const availableCases = listSuiteCases(args.datasetDir, selection.suite);
  const selectedCases = selectEvaluationCases(args.datasetDir, selection);
  const completeSelection = isCompleteCaseSelection(selection);
  const detectorEnv = createAtdDetectorEnvironment();
  const cueMatcher = lexiconCueMatcher(detectorEnv.lexicon);

  // One diagnose function, two possible passes. The deterministic rule-signals
  // baseline always runs; the reviewed pass runs only when explicitly requested
  // via --passes/--with-reviewed-pass and a review backend is available. The
  // reviewer is a mock (no API key needed) when --mock-review is set, otherwise
  // the model gateway reviewer when --review-model + a key exist.
  const reviewer = args.useMockReview
    ? createEvalMockReviewer(args.mockReview!)
    : args.autoEnabled
      ? await createModelSignalReviewer(args.modelApiKey!)
      : null;
  const reviewCache = createReviewCache();
  const diagnose: ConversationDiagnose<string> = (diagnoseInput, projectId) =>
    diagnoseConversation(
      diagnoseInput,
      {
        catalog: builtinDiagnosticCatalog,
        // The mock reviewer ignores its context argument, so it is safe to widen
        // its void-context type to the string context used here.
        reviewer: reviewer as never,
        reviewCache,
      },
      projectId,
    );

  // Build the pass list directly from the explicit request. rule-signals never
  // calls the reviewer even though one may be attached; reviewed-diagnosis does.
  const modes: RunMode[] = args.requestedPasses.map((profile) => ({
    mode: profile,
    reviewModel:
      profile === 'reviewed-diagnosis' ? (args.useMockReview ? 'mock' : args.reviewModel) : null,
  }));

  const gold = captureGoldSnapshot(selectedCases);

  logProgress('run_start', {
    datasetDir: args.datasetDir,
    suite: args.suite,
    selectedCases: selectedCases.length,
    totalCases: availableCases.length,
    modes: modes.map((mode) => mode.mode),
    gold,
  });

  mkdirSync(dirname(args.outputStem), { recursive: true });

  for (const mode of modes) {
    const artifacts = artifactsFor(mode.mode);
    rmSync(artifacts.scorePath, { force: true });
    const { submissions, metadata } = await runDiagnosisForMode(
      mode,
      diagnose,
      selectedCases,
      detectorEnv,
      gold,
      cueMatcher,
    );
    writeFileSync(artifacts.submissionPath, serializeSubmissionJsonl(submissions));
    // Reload the written JSONL (the scorer's view) and assert the round trip kept
    // one entry per case with the same finding counts.
    const reloaded = reloadSubmissionJsonl(readFileSync(artifacts.submissionPath, 'utf8'));
    assertSubmissionRoundTrip(submissions, reloaded);

    let layered: LayeredReport | undefined;
    if (args.shouldScore && completeSelection) {
      const score = runAtdScorer(
        artifacts.submissionPath,
        artifacts.scorePath,
        startedAt,
        logProgress,
      );
      assertScorerPredictionTotal(
        score,
        submissions.reduce((total, entry) => total + entry.findings.length, 0),
      );
      // Layered metrics use ONLY the official scorer's matches; candidate/verified
      // are raw funnel accounting when the scorer does not score a layer.
      layered = buildLayeredReport(submissions, score, metadata.funnel);
      metadata.layered = layered;
    } else if (args.shouldScore) {
      logProgress('score_skipped', {
        mode: mode.mode,
        reason: 'partial_selection',
        selectedCases: selectedCases.length,
        totalCases: availableCases.length,
      });
    }

    writeFileSync(artifacts.metaPath, `${JSON.stringify(metadata, null, 2)}\n`);

    console.log(
      JSON.stringify(
        {
          mode: mode.mode,
          capability: metadata.capability,
          submissionPath: artifacts.submissionPath,
          metaPath: artifacts.metaPath,
          cases: submissions.length,
          casesWithFindings: submissions.filter((entry) => entry.findings.length > 0).length,
          findingCount: submissions.reduce((total, entry) => total + entry.findings.length, 0),
          // attempted/succeeded/failed/skipped for this pass.
          caseStats: metadata.caseStats,
          // candidate -> mechanicalGate -> publication -> optional review.
          funnel: metadata.funnel,
          ...(layered ? { layered } : {}),
        },
        null,
        2,
      ),
    );
  }

  console.log(
    JSON.stringify(
      {
        datasetDir: args.datasetDir,
        suite: args.suite,
        modes: modes.map((mode) => mode.mode),
        gold,
      },
      null,
      2,
    ),
  );
  logProgress('run_done', { durationMs: Date.now() - startedAt });
}

interface ModeRun {
  submissions: AtdSubmissionEntry[];
  metadata: EvaluationMetadata;
}

async function runDiagnosisForMode(
  mode: RunMode,
  diagnose: ConversationDiagnose<string>,
  selectedCases: readonly string[],
  detectorEnv: ReturnType<typeof createAtdDetectorEnvironment>,
  gold: GoldSnapshot,
  cueMatcher: ReturnType<typeof lexiconCueMatcher>,
): Promise<ModeRun> {
  const submissions: AtdSubmissionEntry[] = [];
  const modeFunnels: DiagnosisStageCounters[] = [];
  const capability = diagnosisCapabilities(mode.mode);
  const metadata: EvaluationMetadata = {
    version: EVALUATION_METADATA_VERSION,
    datasetDir: args.datasetDir,
    suite: args.suite,
    profile: mode.mode,
    capability,
    gold,
    // The review backend label has ONE authoritative home: `runConfig.reviewModel`
    // (+ `useMockReview`). A pure rule-signals run carries neither key.
    runConfig: {
      passes: args.requestedPasses,
      enrich: {
        enabled: args.enrichEnabled,
        inferProseDelegation: args.proseDelegationEnabled,
      },
      // Review backend / mock-review flags are inputs that only matter when the
      // reviewed pass runs; omit them entirely on a rule-signals run.
      ...(mode.reviewModel !== null
        ? { reviewModel: mode.reviewModel, useMockReview: args.useMockReview }
        : {}),
    },
    funnel: sumDiagnosisFunnels([]),
    caseStats: { attempted: 0, succeeded: 0, failed: 0, skipped: 0 },
    cases: {},
  };

  // Process every selected case in isolation: one case throwing must not discard
  // the submissions the other cases in this round already produced. The
  // projection owns explosion + the span-to-turn-anchor event-id index exactly once; the
  // runner never re-explodes or rebuilds an alias map.
  const run = await runCasesIsolated(selectedCases, async (caseId) => {
    const { task, transcripts } = loadAtdCase(args.datasetDir, caseId);
    const projection = toTrajectory(task, transcripts);
    // Collection-adapter enrichment (source-agnostic, keyword/OTel based). It
    // only fills unknown error status / missing handoff and marks every change
    // inferred; disable via --enrich false to keep the format-faithful projection.
    const trajectory = enrichTrajectoryEvidence(
      projection.trajectory,
      resolveEvaluationEnrichmentOptions(
        {
          enabled: args.enrichEnabled,
          inferProseDelegation: args.proseDelegationEnabled,
        },
        cueMatcher,
      ),
    );
    const caseStartedAt = Date.now();
    logProgress('case_start', {
      mode: mode.mode,
      caseId,
      transcripts: transcripts.length,
      events: trajectory.events.length,
    });

    const result = await diagnose(
      {
        trajectory,
        window: {
          startMs: trajectory.startedAt,
          endMs: trajectory.finishedAt ?? trajectory.startedAt + 1,
          conversationIds: [trajectory.conversationId],
        },
        options: {
          profile: mode.mode,
          // Reviewed discovery runs whole-trajectory so the runner scores full recall.
          ...(mode.mode === 'reviewed-diagnosis'
            ? { reviewerDiscoveryPolicy: 'whole_trajectory' as const }
            : {}),
          reviewModel: mode.reviewModel,
          env: detectorEnv,
        },
      },
      BENCHMARK_PROJECT_ID,
    );

    // Project every internal published finding onto the ATD schema. All types
    // are copied verbatim except capability-unavailable, which the exporter
    // projects onto ATD's capability-mismatch (environment attribution kept).
    // Evidence ids resolve to turn-anchor ids via the projection.s resolver;
    // the anchor-first ordering is owned by the detector.
    const confirmedFindings = result.findings.filter((finding) => finding.status === 'confirmed');
    const leadFindingCount = result.findings.length - confirmedFindings.length;
    const predictions = result.findings.map((finding) =>
      buildPredictedFinding(projection.turnAnchorIds, finding, {
        resolveEventId: projection.resolveEventId,
      }),
    );
    const rootCauseId = result.rootCauseFindingId;
    const assessmentCount = result.signalAssessments.length;

    // Root-cause selection is a reviewed-diagnosis capability; rule-signals does
    // not select (or export) a root cause.
    const rootCauseFindingIndex =
      capability.rootCauseSelection && rootCauseId
        ? result.findings.findIndex((finding) => finding.id === rootCauseId)
        : -1;
    const funnel = summarizeDiagnosisFunnel(result);
    modeFunnels.push(funnel);
    // Per-case metadata omits review/root-cause fields the pass cannot produce,
    // so a pure rule-signals artifact never carries them.
    metadata.cases[task.caseId] = {
      status: 'succeeded',
      error: null,
      predictionKinds: predictions.map((prediction) => prediction.type),
      ...(capability.rootCauseSelection ? { rootCauseFindingId: rootCauseId } : {}),
      ...(capability.semanticReview
        ? {
            review: {
              used: result.usedModelReview,
              cached: result.usedCachedReview,
              completed: result.reviewerRefs.length > 0,
              error: result.reviewError,
            },
          }
        : {}),
      funnel,
    };
    logProgress('case_done', {
      mode: mode.mode,
      caseId,
      durationMs: Date.now() - caseStartedAt,
      assessments: assessmentCount,
      internalPublished: result.findings.length,
      serialized: predictions.length,
      confirmed: confirmedFindings.length,
      leads: leadFindingCount,
      candidates: funnel.candidate.ruleCount,
      verified: funnel.mechanicalGate.verifiedCount,
      published: funnel.publication.publishedCount,
      ...(funnel.review
        ? {
            reviewed: funnel.review.reviewedCount,
            rejectedReview: funnel.review.rejectedCount,
            abstained: funnel.review.abstainedCount,
            failures: funnel.review.failureCount,
          }
        : {}),
      ...(capability.rootCauseSelection ? { rootCauseFindingId: rootCauseId } : {}),
    });
    return {
      caseId: task.caseId,
      summary:
        predictions.map((prediction) => prediction.summary).join('; ') ||
        'Provon produced no confirmed finding.',
      ...(rootCauseFindingIndex >= 0 ? { rootCauseFindingIndex } : {}),
      findings: predictions,
    } satisfies AtdSubmissionEntry;
  });

  // Failed/skipped cases get a traceable meta entry with no submission. A failed
  // case's diagnosis funnel is not aggregated into the pass funnel (it never
  // completed), so its absence does not distort tiered counts.
  for (const outcome of run.outcomes) {
    if (outcome.status === 'succeeded') {
      submissions.push(outcome.result!);
      continue;
    }
    metadata.cases[outcome.caseId] = {
      status: outcome.status,
      error: outcome.error,
      predictionKinds: [],
    };
    logProgress(outcome.status === 'failed' ? 'case_failed' : 'case_skipped', {
      mode: mode.mode,
      caseId: outcome.caseId,
      error: outcome.error,
    });
  }
  metadata.caseStats = run.stats;
  metadata.funnel = sumDiagnosisFunnels(modeFunnels);
  return { submissions, metadata };
}

function logProgress(event: string, fields: Record<string, unknown>): void {
  if (!args.progress) return;
  const values = Object.entries(fields)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(' ');
  console.error(`[atd] ${event}${values ? ` ${values}` : ''}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
