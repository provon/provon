import { describe, expect, it } from 'vitest';
import {
  diagnoseConversation,
  type ConversationDiagnose,
  type ConversationDiagnosisDeps,
} from './index.js';
import { createReviewCache } from './review-cache.js';
import { summarizeDiagnosisFunnel, sumDiagnosisFunnels } from './telemetry.js';
import { emptyReviewAudit, type ReviewAuditCounters } from './review-audit.js';
import { builtinDiagnosticCatalog } from '../detectors/catalog.js';
import { createMockSignalReviewer } from '../__mocks__/signal-reviewer.js';
import {
  agentResponse,
  assistantMessage,
  invokeAgent,
  userMessage,
} from '../detectors/__fixtures__/delegation-input.js';
import { makeFixtureTrajectory } from '../detectors/__fixtures__/trajectory.js';
import type { EvaluatedSignal } from '../signals/types.js';
import type { FindingCandidate } from '../findings/types.js';
import type { DiagnosisProfile } from './diagnosis-profile.js';
import type { SignalReviewer } from '../review/schema.js';
import { detectorEnvironmentFixture } from '../__fixtures__/detector-environment.js';
import type { ConversationTrajectoryEvent } from '@provon/observability/conversation/trajectory';

function delegatingInvoke(
  id: string,
  sequence: number,
  agentName: string,
  instruction: string,
): ConversationTrajectoryEvent {
  const base = invokeAgent(id, sequence, agentName);
  return {
    ...base,
    content: {
      role: null,
      text: instruction,
      blocks: [{ type: 'text', content: instruction }],
    },
  };
}

/**
 * Same fixture as the review-policy test: a delegated retrieval whose subagent
 * answered background only and the ledger marks the open fact unsatisfied, so a
 * `plan_step_not_executed` candidate requiring semantic review fires.
 */
function buildTrajectory() {
  return makeFixtureTrajectory({
    conversationId: 'conv-funnel',
    events: [
      userMessage('u1', 0, 'Research the X100 model.'),
      delegatingInvoke(
        'ia1',
        1,
        'researcher',
        'find the current price and availability of the X100 model',
      ),
      agentResponse('r1', 2, 'researcher', 'I reviewed the request and summarized the background.'),
      {
        ...assistantMessage(
          'ctx1',
          4,
          'is_request_satisfied: { "answer": false, "reason": "not yet found price" }',
        ),
        kind: 'span' as const,
        source: {
          kind: 'span' as const,
          traceId: 'trace-1',
          spanId: 'span-ctx1',
          parentSpanId: null,
        },
      },
    ],
  });
}

function buildRunner(reviewer: SignalReviewer | null) {
  const env = detectorEnvironmentFixture();
  const deps: ConversationDiagnosisDeps = {
    catalog: builtinDiagnosticCatalog,
    reviewer,
    env,
    reviewCache: createReviewCache(),
  };
  const run: ConversationDiagnose = (request) => diagnoseConversation(request, deps);
  return { run, env };
}

function signalCandidate(id: string, decision: EvaluatedSignal['decision']): EvaluatedSignal {
  return {
    signal: {
      id,
      categoryKey: 'plan-step-omitted',
      stage: 'execution',
      attribution: 'agent',
      reviewFamily: 'goal_outcome',
      evidenceKind: 'lexical_lead',
      observedParticipant: null,
      title: id,
      summary: '',
      severity: 'info',
      score: 0,
      confidence: 0,
      signalSignature: `sig-${id}`,
      evidenceRefs: [],
      causality: { kind: 'independent', causedBy: [] },
      anchor: null,
      rootCauseLocation: null,
      diagnosticRationale: null,
      remediationHint: null,
      relatedEventIds: [],
      metadata: {},
      handoff: { aggregationKey: `handoff-${id}`, evidenceChain: [], anchor: null, tool: null },
    },
    decision,
    observationRole: 'independent',
    rootSignalId: null,
    pendingReview: false,
  };
}

function confirmedFinding(id: string): FindingCandidate {
  return {
    id,
    severity: 'info',
    score: 0,
    confidence: 0,
    title: id,
    summary: null,
    rootCauseSummary: null,
    suggestedFix: null,
    categoryKey: 'plan-step-omitted',
    stage: 'execution',
    attribution: 'agent',
    signalSignature: `sig-${id}`,
    clusterFingerprint: `cluster-${id}`,
    observationFingerprint: `obs-${id}`,
    observationRole: 'independent',
    evidence: [],
    window: { startMs: 0, endMs: 10_000 },
    metadata: {},
    status: 'confirmed',
    displayRank: 0,
    admissionSource: 'model',
  };
}

async function diagnose(mode: DiagnosisProfile, reviewer: SignalReviewer | null) {
  const { run, env } = buildRunner(reviewer);
  const result = await run({
    trajectory: buildTrajectory(),
    window: { startMs: 0, endMs: 10_000 },
    options: { env, profile: mode },
  });
  // The profile must flow out natively on the result; no caller override here.
  expect(result.profile).toBe(mode);
  return summarizeDiagnosisFunnel(result);
}

describe('diagnosis funnel projection', () => {
  it('always + confirm routes every verified candidate through the reviewer and accepts findings', async () => {
    const f = await diagnose(
      'reviewed-diagnosis',
      createMockSignalReviewer({ mode: 'confirm-all' }),
    );

    expect(f.candidate.ruleCount).toBeGreaterThan(0);
    // Production: mechanically-verified candidates go through the reviewer.
    expect(f.review?.reviewedCount).toBeGreaterThan(0);
    expect(f.publication.publishedCount).toBeGreaterThan(0);
    expect(f.review?.usedModelReview).toBe(true);
    // No audit leakage.
    expect(f.review?.rejectedCount).toBe(0);
    expect(f.review?.abstainedCount).toBe(0);
    expect(f.review?.failureCount).toBe(0);
    expect(f.review?.error).toBeNull();
    // Reconciliation: rule candidates = mechanicalFiltered + verified.
    expect(f.mechanicalGate.verifiedCount).toBe(
      f.candidate.ruleCount - f.mechanicalGate.filteredCount,
    );

    // --- dual-entry candidate layer --------------------------------------
    // Entry 1 is the rule sweep; no model-discovery candidates are wired yet.
    expect(f.candidate.modelDiscoveredCount).toBe(0);
    expect(f.candidate.mergedCount).toBe(f.candidate.ruleCount);
    // The model accepted every admitted candidate and the post gate kept them:
    // accepted = published + postGateRejected.
    expect(f.review?.acceptedCount).toBeGreaterThan(0);
    expect(f.review?.acceptedCount).toBe(
      f.publication.publishedCount + (f.review?.postGateRejectedCount ?? 0),
    );
  });

  it('always + reject rejects candidates and records zero accepted findings', async () => {
    const f = await diagnose(
      'reviewed-diagnosis',
      createMockSignalReviewer({ mode: 'reject-all' }),
    );

    expect(f.publication.publishedCount).toBe(0);
    expect(f.review?.reviewedCount).toBeGreaterThan(0);
    expect(f.review?.rejectedCount).toBeGreaterThan(0);
    expect(f.review?.abstainedCount).toBe(0);
    expect(f.review?.failureCount).toBe(0);
  });

  it('always + abstain leaves findings empty and records abstentions', async () => {
    const f = await diagnose(
      'reviewed-diagnosis',
      createMockSignalReviewer({ mode: 'abstain-all' }),
    );

    expect(f.publication.publishedCount).toBe(0);
    expect(f.review?.abstainedCount).toBeGreaterThan(0);
    expect(f.review?.failureCount).toBe(0);
  });

  it('fail-closed: no reviewer wired fails closed with zero findings but retained failure counters', async () => {
    const f = await diagnose('reviewed-diagnosis', null);

    expect(f.publication.publishedCount).toBe(0);
    expect(f.review?.usedModelReview).toBe(false);
    expect(f.review?.error).toBe('model_review_unavailable');
    expect(f.review?.failureCount).toBeGreaterThan(0);
    // The neutral cue candidate entered the funnel and was held for review.
    expect(f.candidate.mergedCount).toBeGreaterThan(0);
    expect(f.review?.reviewedCount).toBeGreaterThan(0);
  });

  it('rule-signals baseline performs no review and emits no review layer', async () => {
    const f = await diagnose('rule-signals', createMockSignalReviewer({ mode: 'confirm-all' }));

    // The reviewer is attached, but the profile never means no review calls —
    // the whole review layer is absent rather than zeroed.
    expect(f.review).toBeUndefined();
    // On the rule path neutral cues bundle and never surface; this fixture
    // yields no published confirmed finding.
    expect(f.publication.leadCount).toBe(0);
    expect(f.publication.publishedCount).toBe(0);
  });

  it('fail-closed: a hanging reviewer times out, publishes nothing, and retains the failure audit', async () => {
    const hanging: SignalReviewer = {
      // Never resolves within the production deadline.
      evaluate: async () => new Promise<never>(() => {}),
    };
    const { run, env } = buildRunner(hanging);
    const result = await run({
      trajectory: buildTrajectory(),
      window: { startMs: 0, endMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis', reviewTimeoutMs: 25 },
    });
    const f = summarizeDiagnosisFunnel(result);

    expect(result.findings.some((finding) => finding.status !== 'lead')).toBe(false);
    expect(result.reviewError).toContain('timed_out');
    expect(f.publication.publishedCount).toBe(0);
    expect(f.review?.failureCount).toBeGreaterThan(0);
    expect(f.review?.reviewedCount).toBeGreaterThan(0);
    expect(f.review?.acceptedCount).toBe(0);
    expect(f.review?.reviewedCount).toBeGreaterThan(0);
  });

  it('propagates the native result.profile so a rule-signals run never reports reviewed', async () => {
    // Regression (profile-passing bug): the diagnosis result now carries the
    // profile it ran under, so the rule-signals funnel must self-identify as
    // rule-signals — not default to reviewed-diagnosis — and carry no review layer.
    const noneF = await diagnose('rule-signals', createMockSignalReviewer({ mode: 'confirm-all' }));
    expect(noneF.profile).toBe('rule-signals');
    expect(noneF.review).toBeUndefined();

    const summed = sumDiagnosisFunnels([noneF, noneF]);
    expect(summed.profile).toBe('rule-signals');
    expect(summed.review).toBeUndefined();
    expect(summed.publication.publishedCount).toBe(noneF.publication.publishedCount * 2);
    expect(summed.candidate.ruleCount).toBe(noneF.candidate.ruleCount * 2);
  });

  it('reports mixed profile when summed runs disagree and unions the review layer', () => {
    const standard = summarizeDiagnosisFunnel({
      signalAssessments: [],
      findings: [],
      reviewError: null,
      usedModelReview: true,
      usedCachedReview: false,
      reviewerRefs: ['r'],
      reviewAudit: emptyReviewAudit(),
      discoveredCandidateCount: 0,
      profile: 'reviewed-diagnosis',
    });
    const none = summarizeDiagnosisFunnel({
      signalAssessments: [],
      findings: [],
      reviewError: null,
      usedModelReview: false,
      usedCachedReview: false,
      reviewerRefs: [],
      reviewAudit: emptyReviewAudit(),
      discoveredCandidateCount: 0,
      profile: 'rule-signals',
    });
    expect(standard.review).toBeDefined();
    expect(none.review).toBeUndefined();
    const summed = sumDiagnosisFunnels([standard, none]);
    expect(summed.profile).toBe('mixed');
    expect(summed.review).toBeDefined(); // reviewed run contributes the layer
    expect(sumDiagnosisFunnels([standard, standard]).profile).toBe('reviewed-diagnosis');
    expect(sumDiagnosisFunnels([none, none]).profile).toBe('rule-signals');
    expect(sumDiagnosisFunnels([]).profile).toBe('reviewed-diagnosis');
  });

  it('closure-failed candidates are abstained but NOT counted as model-reviewed', () => {
    // Regression: a candidate withheld for evidence-closure failure never reached
    // the model bundle. It must appear in abstained but not in reviewed.
    const audit: ReviewAuditCounters = emptyReviewAudit();
    audit.candidatesDiscovered = 2; // two rule candidates entered discovery
    audit.candidatesSentToReview = 1; // only one closed and reached the model
    audit.abstained = 1; // the closure-failed candidate was adjudicated here
    audit.accepted = 1; // the bundle candidate the model accepted
    const f = summarizeDiagnosisFunnel({
      signalAssessments: [
        // closure-failed candidate (never reached the bundle)
        signalCandidate('ghost', { status: 'withheld', reason: 'proof_not_closed' }),
        // bundle candidate the model accepted and published
        signalCandidate('real', { status: 'confirmed', source: 'review' }),
      ],
      findings: [confirmedFinding('f1')],
      reviewError: null,
      usedModelReview: true,
      usedCachedReview: false,
      reviewerRefs: ['m'],
      reviewAudit: audit,
      discoveredCandidateCount: 0,
      profile: 'reviewed-diagnosis',
    });

    expect(f.candidate.ruleCount).toBe(2);
    expect(f.candidate.mergedCount).toBe(2);
    // Only the bundle candidate was reviewed; the ghost is abstained, not reviewed.
    expect(f.review?.reviewedCount).toBe(1);
    expect(f.review?.abstainedCount).toBe(1);
    expect(f.review?.acceptedCount).toBe(1);
    expect(f.publication.publishedCount).toBe(1);
    expect(f.review?.postGateRejectedCount).toBe(0);
  });

  it('postGateRejected reconciles model-accepted but post-gate re-withheld candidates', () => {
    // The model accepted a candidate, but the post gate (mechanical re-check /
    // causal grouping / cap) re-withheld it: it must show as accepted but not
    // published, and surface as a post-gate rejection.
    const audit: ReviewAuditCounters = emptyReviewAudit();
    audit.candidatesDiscovered = 1;
    audit.candidatesSentToReview = 1;
    audit.accepted = 1;
    const f = summarizeDiagnosisFunnel({
      signalAssessments: [signalCandidate('a', { status: 'withheld', reason: 'publication_cap' })],
      findings: [],
      reviewError: null,
      usedModelReview: true,
      usedCachedReview: false,
      reviewerRefs: ['m'],
      reviewAudit: audit,
      discoveredCandidateCount: 0,
      profile: 'reviewed-diagnosis',
    });
    expect(f.review?.acceptedCount).toBe(1);
    expect(f.publication.publishedCount).toBe(0);
    expect(f.review?.postGateRejectedCount).toBe(1);
    expect(f.publication.postFilteredCount).toBe(1);
  });

  it('surfaces weak leads withheld for insufficient corroboration as a named gate bucket', () => {
    // A one-event lexical lead the rules could not close and which carries no
    // independent corroborating event: it lands in the mechanical gate as a weak
    // lead withhold, NOT as a review-unavailable withhold.
    const audit = emptyReviewAudit();
    audit.candidatesDiscovered = 1;
    const f = summarizeDiagnosisFunnel({
      signalAssessments: [
        signalCandidate('w1', { status: 'withheld', reason: 'insufficient_corroboration' }),
      ],
      findings: [],
      reviewError: null,
      usedModelReview: false,
      usedCachedReview: false,
      reviewerRefs: [],
      reviewAudit: audit,
      discoveredCandidateCount: 0,
      profile: 'rule-signals',
    });
    expect(f.profile).toBe('rule-signals');
    expect(f.review).toBeUndefined();
    expect(f.mechanicalGate.filteredCount).toBe(1);
    expect(f.mechanicalGate.weakLeadWithheldCount).toBe(1);
    expect(f.mechanicalGate.withheldReasons).toEqual({ insufficient_corroboration: 1 });
    expect(f.mechanicalGate.verifiedCount).toBe(0);
  });

  it('consumes the real result.discoveredCandidateCount and reconciles the merged union', () => {
    // modelDiscoveredCandidateCount must read the diagnosis result's real
    // discovery count, and mergedCount must equal rule + (already-deduped) discoveries.
    const audit: ReviewAuditCounters = emptyReviewAudit();
    audit.candidatesDiscovered = 1; // one rule candidate entered
    audit.candidatesSentToReview = 1;
    audit.accepted = 2; // the rule candidate + one admitted discovery
    audit.rejected = 1; // a discovery the post gate turned away
    const f = summarizeDiagnosisFunnel({
      signalAssessments: [
        signalCandidate('rule', { status: 'confirmed', source: 'review' }),
        signalCandidate('disco', { status: 'confirmed', source: 'review' }),
      ],
      findings: [confirmedFinding('f1'), confirmedFinding('f2')],
      reviewError: null,
      usedModelReview: true,
      usedCachedReview: false,
      reviewerRefs: ['m'],
      reviewAudit: audit,
      discoveredCandidateCount: 1, // the real post-gate-admitted discovery count
      profile: 'reviewed-diagnosis',
    });
    expect(f.candidate.ruleCount).toBe(1);
    expect(f.candidate.modelDiscoveredCount).toBe(1);
    expect(f.candidate.mergedCount).toBe(2);
    expect(f.publication.publishedCount).toBe(2);
    expect(f.review?.postGateRejectedCount).toBe(0);
  });

  it('sumDiagnosisFunnels aggregates across runs', () => {
    const a = summarizeDiagnosisFunnel({
      signalAssessments: [],
      findings: [],
      reviewError: null,
      usedModelReview: false,
      usedCachedReview: false,
      reviewerRefs: [],
      reviewAudit: emptyReviewAudit(),
      discoveredCandidateCount: 0,
      profile: 'reviewed-diagnosis',
    });
    expect(a.candidate.ruleCount).toBe(0);
    expect(a.publication.publishedCount).toBe(0);
    const summed = sumDiagnosisFunnels([a, a]);
    expect(summed.candidate.ruleCount).toBe(0);
    expect(summed.publication.publishedCount).toBe(0);
    expect(summed.candidate.mergedCount).toBe(0);
  });

  it('exposes rejection and lead reason distributions consumable by telemetry/export', () => {
    const f = summarizeDiagnosisFunnel({
      signalAssessments: [
        signalCandidate('r1', { status: 'rejected', reason: 'model_review_dismissed' }),
        signalCandidate('r2', { status: 'rejected', reason: 'model_review_dismissed' }),
        signalCandidate('r3', { status: 'rejected', reason: 'model_review_duplicate' }),
        signalCandidate('l1', { status: 'lead', reason: 'unclosed_lexical_signal' }),
      ],
      findings: [],
      reviewError: null,
      usedModelReview: true,
      usedCachedReview: false,
      reviewerRefs: [],
      reviewAudit: emptyReviewAudit(),
      discoveredCandidateCount: 0,
      profile: 'reviewed-diagnosis',
    });
    expect(f.publication.rejectionReasons).toEqual({
      model_review_dismissed: 2,
      model_review_duplicate: 1,
    });
    expect(f.publication.leadReasons).toEqual({ unclosed_lexical_signal: 1 });

    const summed = sumDiagnosisFunnels([f, f]);
    expect(summed.publication.rejectionReasons).toEqual({
      model_review_dismissed: 4,
      model_review_duplicate: 2,
    });
    expect(summed.publication.leadReasons).toEqual({ unclosed_lexical_signal: 2 });
  });
});
