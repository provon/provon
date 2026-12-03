import { describe, expect, it } from 'vitest';
import {
  diagnoseConversation,
  type ConversationDiagnose,
  type ConversationDiagnosisDeps,
} from './index.js';
import { createReviewCache } from './review-cache.js';
import { builtinDiagnosticCatalog } from '../detectors/catalog.js';
import {
  agentResponse,
  assistantMessage,
  invokeAgent,
  userMessage,
} from '../detectors/__fixtures__/delegation-input.js';
import { makeFixtureTrajectory } from '../detectors/__fixtures__/trajectory.js';
import { detectorEnvironmentFixture } from '../__fixtures__/detector-environment.js';
import { createDetectorEnvironment } from '../detectors/detector-environment.js';
import type { ConversationTrajectoryEvent } from '@provon/observability/conversation/trajectory';
import type { ReviewOutput } from '../review/review-response.js';
import type { SignalReviewer } from '../review/schema.js';
import {
  closedEvidence,
  openEvidence,
  SUPPORTED_CASE_ASSESSMENT,
} from '../__fixtures__/evidence-assessment.js';

function delegatingInvoke(
  id: string,
  sequence: number,
  agentName: string,
  instruction: string,
): ConversationTrajectoryEvent {
  const base = invokeAgent(id, sequence, agentName);
  return {
    ...base,
    content: { role: null, text: instruction, blocks: [{ type: 'text', content: instruction }] },
  };
}

/** Produces a reviewable `plan_step_not_executed` candidate. */
function buildTrajectory() {
  return makeFixtureTrajectory({
    conversationId: 'conv-audit',
    events: [
      userMessage('u1', 0, 'Research the X100 model.'),
      delegatingInvoke(
        'ia1',
        1,
        'researcher',
        'find the current price and availability of the X100',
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

function confirmAll(): SignalReviewer {
  return {
    async evaluate({ bundle }): Promise<ReviewOutput> {
      return {
        verdicts: bundle.signals.map((signal) => ({
          signalId: signal.signalId,
          disposition: 'confirmed' as const,
          supportingFactIds: bundle.signalEvidenceLinks
            .filter((link) => link.signalId === signal.signalId)
            .map((link) => link.factId),
          contradictingFactIds: [],
          causalRole: 'independent' as const,
          parentSignalId: null,
          findingStatement: 'The cited facts establish the observed issue.',
          confidence: 0.82,
          caseAssessment: SUPPORTED_CASE_ASSESSMENT,
          evidence: closedEvidence(),
        })),
        reviewerRefs: ['test:confirm'],
        metadata: { model: 'test-model' },
      };
    },
  };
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

describe('review audit counters (production always, fail closed)', () => {
  it('accept path records accepted and carries reviewMetadata', async () => {
    const { run, env } = buildRunner(confirmAll());
    const result = await run({
      trajectory: buildTrajectory(),
      window: { fromMs: 0, toMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis' },
    });
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.reviewAudit.accepted).toBeGreaterThan(0);
    expect(result.reviewAudit.rejected).toBe(0);
    expect(result.reviewAudit.failures).toBe(0);
    expect(result.reviewAudit.reviewCalls).toBe(1);
    expect(result.reviewMetadata.model).toBe('test-model');
    // Confidence surfaced onto the reviewed signal's audit metadata.
    const reviewed = result.signalAssessments.find((a) => a.decision.status === 'confirmed');
    expect(
      (reviewed?.signal.metadata.review as { confidence?: number } | undefined)?.confidence,
    ).toBe(0.82);
  });

  it('reject path records rejected and publishes nothing', async () => {
    const reviewer: SignalReviewer = {
      async evaluate({ bundle }): Promise<ReviewOutput> {
        return {
          verdicts: bundle.signals.map((signal) => ({
            signalId: signal.signalId,
            disposition: 'dismissed' as const,
            supportingFactIds: [],
            contradictingFactIds: [],
            causalRole: 'independent' as const,
            parentSignalId: null,
            findingStatement: '',
            caseAssessment: 'insufficient_information',
            evidence: openEvidence(),
          })),
          reviewerRefs: ['test:reject'],
          metadata: {},
        };
      },
    };
    const { run, env } = buildRunner(reviewer);
    const result = await run({
      trajectory: buildTrajectory(),
      window: { fromMs: 0, toMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis' },
    });
    expect(result.findings).toEqual([]);
    expect(result.reviewAudit.rejected).toBeGreaterThan(0);
    expect(result.reviewAudit.accepted).toBe(0);
  });

  it('abstain path records abstained and publishes nothing', async () => {
    const reviewer: SignalReviewer = {
      async evaluate({ bundle }): Promise<ReviewOutput> {
        return {
          verdicts: bundle.signals.map((signal) => ({
            signalId: signal.signalId,
            disposition: 'inconclusive' as const,
            supportingFactIds: [],
            contradictingFactIds: [],
            causalRole: 'independent' as const,
            parentSignalId: null,
            findingStatement: '',
            caseAssessment: 'insufficient_information',
            evidence: openEvidence(),
          })),
          reviewerRefs: ['test:abstain'],
          metadata: {},
        };
      },
    };
    const { run, env } = buildRunner(reviewer);
    const result = await run({
      trajectory: buildTrajectory(),
      window: { fromMs: 0, toMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis' },
    });
    expect(result.findings).toEqual([]);
    expect(result.reviewAudit.abstained).toBeGreaterThan(0);
    expect(result.reviewAudit.failures).toBe(0); // a deliberate abstain is not a hard failure
  });

  it('missing reviewer (no provider wired) fails closed and counts missing_reviewer', async () => {
    const { run, env } = buildRunner(null);
    const result = await run({
      trajectory: buildTrajectory(),
      window: { fromMs: 0, toMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis' },
    });
    expect(result.findings.some((f) => f.status !== 'lead')).toBe(false);
    expect(result.reviewError).toBe('model_review_unavailable');
    expect(result.reviewAudit.failures).toBeGreaterThan(0);
    expect(result.reviewAudit.failureKinds.missing_reviewer).toBeGreaterThan(0);
  });

  it('missing model/provider (reviewer returns no_model) is a hard failure, not an abstain', async () => {
    const reviewer: SignalReviewer = {
      async evaluate({ bundle }): Promise<ReviewOutput> {
        return {
          verdicts: bundle.signals.map((signal) => ({
            signalId: signal.signalId,
            disposition: 'inconclusive' as const,
            supportingFactIds: [],
            contradictingFactIds: [],
            causalRole: 'independent' as const,
            parentSignalId: null,
            findingStatement: '',
            caseAssessment: 'insufficient_information',
            evidence: openEvidence(),
          })),
          reviewerRefs: [],
          error: 'no_review_model',
          metadata: { reason: 'no_model' },
        };
      },
    };
    const { run, env } = buildRunner(reviewer);
    const result = await run({
      trajectory: buildTrajectory(),
      window: { fromMs: 0, toMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis' },
    });
    expect(result.findings.some((f) => f.status !== 'lead')).toBe(false);
    expect(result.reviewAudit.failures).toBeGreaterThan(0);
    expect(result.reviewAudit.failureKinds.missing_model).toBeGreaterThan(0);
  });

  it('budget exhaustion is a distinct fail-closed failure', async () => {
    const reviewer: SignalReviewer = {
      async evaluate({ bundle }): Promise<ReviewOutput> {
        return {
          verdicts: bundle.signals.map((signal) => ({
            signalId: signal.signalId,
            disposition: 'inconclusive' as const,
            supportingFactIds: [],
            contradictingFactIds: [],
            causalRole: 'independent' as const,
            parentSignalId: null,
            findingStatement: '',
            caseAssessment: 'insufficient_information',
            evidence: openEvidence(),
          })),
          reviewerRefs: [],
          error: 'budget_exhausted',
          metadata: { reason: 'budget_exhausted' },
        };
      },
    };
    const { run, env } = buildRunner(reviewer);
    const result = await run({
      trajectory: buildTrajectory(),
      window: { fromMs: 0, toMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis' },
    });
    expect(result.findings.some((f) => f.status !== 'lead')).toBe(false);
    expect(result.reviewAudit.failureKinds.budget_exhausted).toBeGreaterThan(0);
  });

  it('reviewer timeout fails closed and counts a timeout without publishing', async () => {
    const reviewer: SignalReviewer = {
      async evaluate(): Promise<ReviewOutput> {
        // Never resolves within the deadline.
        return new Promise(() => {});
      },
    };
    const { run, env } = buildRunner(reviewer);
    const result = await run({
      trajectory: buildTrajectory(),
      window: { fromMs: 0, toMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis', reviewTimeoutMs: 25 },
    });
    expect(result.findings.some((f) => f.status !== 'lead')).toBe(false);
    expect(result.reviewError).toContain('review_timed_out');
    expect(result.reviewAudit.failures).toBeGreaterThan(0);
    expect(result.reviewAudit.failureKinds.timeout).toBeGreaterThan(0);
  });

  it('caches the review result and serves the second diagnosis from cache', async () => {
    let calls = 0;
    const counting: SignalReviewer = {
      async evaluate({ bundle }): Promise<ReviewOutput> {
        calls += 1;
        return {
          verdicts: bundle.signals.map((signal) => ({
            signalId: signal.signalId,
            disposition: 'confirmed' as const,
            supportingFactIds: bundle.signalEvidenceLinks
              .filter((link) => link.signalId === signal.signalId)
              .map((link) => link.factId),
            contradictingFactIds: [],
            causalRole: 'independent' as const,
            parentSignalId: null,
            findingStatement: 'The cited facts establish the observed issue.',
            caseAssessment: SUPPORTED_CASE_ASSESSMENT,
            evidence: closedEvidence(),
          })),
          reviewerRefs: ['test:cache'],
          metadata: { model: 'cache-model' },
        };
      },
    };
    const { run, env } = buildRunner(counting);
    const trajectory = buildTrajectory();
    const first = await run({
      trajectory,
      window: { fromMs: 0, toMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis' },
    });
    expect(calls).toBe(1);
    expect(first.reviewAudit.cachedReviewHits).toBe(0);
    const second = await run({
      trajectory,
      window: { fromMs: 0, toMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis' },
    });
    expect(calls).toBe(1); // served from cache
    expect(second.reviewAudit.cachedReviewHits).toBe(1);
  });

  it('re-evaluates (cache miss) when the detector env identity changes', async () => {
    let calls = 0;
    const counting: SignalReviewer = {
      async evaluate({ bundle }): Promise<ReviewOutput> {
        calls += 1;
        return {
          verdicts: bundle.signals.map((signal) => ({
            signalId: signal.signalId,
            disposition: 'confirmed' as const,
            supportingFactIds: bundle.signalEvidenceLinks
              .filter((link) => link.signalId === signal.signalId)
              .map((link) => link.factId),
            contradictingFactIds: [],
            causalRole: 'independent' as const,
            parentSignalId: null,
            findingStatement: 'The cited facts establish the observed issue.',
            caseAssessment: SUPPORTED_CASE_ASSESSMENT,
            evidence: closedEvidence(),
          })),
          reviewerRefs: ['test:cache-env'],
          metadata: { model: 'cache-model' },
        };
      },
    };
    const { run, env } = buildRunner(counting);
    const trajectory = buildTrajectory();
    await run({
      trajectory,
      window: { fromMs: 0, toMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis', envIdentity: 'env-A' },
    });
    expect(calls).toBe(1);
    // Same conversation but a different detector env identity must NOT reuse the cache.
    await run({
      trajectory,
      window: { fromMs: 0, toMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis', envIdentity: 'env-B' },
    });
    expect(calls).toBe(2);
  });

  it('cache invalidates when only the compiled lexicon changes (settings/conversation identical)', async () => {
    let calls = 0;
    const counting: SignalReviewer = {
      async evaluate({ bundle }): Promise<ReviewOutput> {
        calls += 1;
        return {
          verdicts: bundle.signals.map((signal) => ({
            signalId: signal.signalId,
            disposition: 'confirmed' as const,
            supportingFactIds: bundle.signalEvidenceLinks
              .filter((link) => link.signalId === signal.signalId)
              .map((link) => link.factId),
            contradictingFactIds: [],
            causalRole: 'independent' as const,
            parentSignalId: null,
            findingStatement: 'The cited facts establish the observed issue.',
            caseAssessment: SUPPORTED_CASE_ASSESSMENT,
            evidence: closedEvidence(),
          })),
          reviewerRefs: ['test:cache-lexicon'],
          metadata: {},
        };
      },
    };
    const { run } = buildRunner(counting);
    const envA = detectorEnvironmentFixture();
    // Same base settings, only an extra compiled lexicon cue.
    const envB = createDetectorEnvironment({
      lexiconOverrides: {
        extraTables: {
          planActionLog: [
            { id: 'test.extra.lexicon.cue', phrase: 'something entirely different|extra cue' },
          ],
        },
      },
    });
    const trajectory = buildTrajectory();
    // envA first call.
    await run({
      trajectory,
      window: { fromMs: 0, toMs: 10_000 },
      options: { env: envA, mode: 'reviewed-diagnosis' },
    });
    expect(calls).toBe(1);
    // Lexicon-only change => cache miss, second reviewer call.
    await run({
      trajectory,
      window: { fromMs: 0, toMs: 10_000 },
      options: { env: envB, mode: 'reviewed-diagnosis' },
    });
    expect(calls).toBe(2);
    // Back to envA => cache hit, no new call.
    await run({
      trajectory,
      window: { fromMs: 0, toMs: 10_000 },
      options: { env: envA, mode: 'reviewed-diagnosis' },
    });
    expect(calls).toBe(2);
  });

  it('reconciles bundle counters exactly: sentToReview == accepted + rejected + abstained', async () => {
    const reviewer: SignalReviewer = {
      async evaluate({ bundle }): Promise<ReviewOutput> {
        return {
          verdicts: bundle.signals.map((signal) => ({
            signalId: signal.signalId,
            disposition: 'confirmed' as const,
            supportingFactIds: bundle.signalEvidenceLinks
              .filter((link) => link.signalId === signal.signalId)
              .map((link) => link.factId),
            contradictingFactIds: [],
            causalRole: 'independent' as const,
            parentSignalId: null,
            findingStatement: 'The cited facts establish the observed issue.',
            caseAssessment: SUPPORTED_CASE_ASSESSMENT,
            evidence: closedEvidence(),
          })),
          reviewerRefs: ['test:reconcile'],
          metadata: {},
        };
      },
    };
    const { run, env } = buildRunner(reviewer);
    const result = await run({
      trajectory: buildTrajectory(),
      window: { fromMs: 0, toMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis' },
    });
    const { accepted, rejected, abstained, failures, candidatesSentToReview } = result.reviewAudit;
    // Every bundle candidate lands in exactly one terminal bucket.
    expect(accepted + rejected + abstained).toBe(candidatesSentToReview);
    expect(failures).toBe(0);
    expect(accepted).toBe(result.findings.length);
  });
});
