import { describe, expect, it } from 'vitest';
import {
  diagnoseConversation,
  type ConversationDiagnose,
  type ConversationDiagnosisDeps,
} from '../../src/diagnosis/index.js';
import { createReviewCache } from '../../src/diagnosis/review-cache.js';
import { builtinDiagnosticCatalog } from '../../src/detectors/catalog.js';
import { trajectory } from '../../src/detectors/__fixtures__/trajectory.js';
import { detectorEnvironmentFixture } from '../../src/__fixtures__/detector-environment.js';
import { summarizeDiagnosisFunnel } from '../../src/diagnosis/telemetry.js';
import type { DiscoveryProposal, ReviewBundle } from '../../src/review/schema.js';
import type { ReviewOutput } from '../../src/review/review-response.js';
import type { SignalReviewer } from '../../src/review/schema.js';
import {
  closedEvidence,
  SUPPORTED_CASE_ASSESSMENT,
} from '../../src/__fixtures__/evidence-assessment.js';

function buildDiagnose(reviewer: SignalReviewer | null) {
  const env = detectorEnvironmentFixture();
  const deps: ConversationDiagnosisDeps = {
    catalog: builtinDiagnosticCatalog,
    reviewer,
    env,
    reviewCache: createReviewCache(),
  };
  const diagnose: ConversationDiagnose = (request) => diagnoseConversation(request, deps);
  return { diagnose, env };
}

function discoveryReviewer(
  discoveries: DiscoveryProposal[] | ((bundle: ReviewBundle) => DiscoveryProposal[]),
  onBundle?: (bundle: ReviewBundle) => void,
): SignalReviewer {
  return {
    async evaluate({ bundle }: { bundle: ReviewBundle }): Promise<ReviewOutput> {
      onBundle?.(bundle);
      return {
        verdicts: [],
        discoveries: typeof discoveries === 'function' ? discoveries(bundle) : discoveries,
        reviewerRefs: ['test-discovery'],
        metadata: { model: 'test' },
      };
    },
  };
}

function acceptDiscovery(overrides: Partial<DiscoveryProposal> = {}): DiscoveryProposal {
  return {
    entryId: 'd1',
    decision: 'accept',
    categoryKey: 'plan-step-omitted',
    supportingFactIds: ['fact:0'],
    contradictingFactIds: [],
    causalRole: 'independent',
    parentRefId: null,
    criterionIds: [],
    statement: 'The agent finalized before verifying the request was actually satisfied.',
    rootCause: null,
    reason: 'Cited boundary fact shows an unconfirmed completion.',
    confidence: 0.9,
    stage: 'global_discovery',
    caseAssessment: SUPPORTED_CASE_ASSESSMENT,
    evidence: closedEvidence(),
    ...overrides,
  };
}

describe('global discovery', () => {
  it('publishes a finding when no rule produced any candidate', async () => {
    let seen: ReviewBundle | null = null;
    const reviewer = discoveryReviewer(
      (bundle) => [acceptDiscovery({ supportingFactIds: [bundle.facts[0]!.factId] })],
      (bundle) => {
        seen = bundle;
      },
    );
    const { diagnose, env } = buildDiagnose(reviewer);
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-discover',
        userGoal: 'Book the Q3 offsite room.',
        finalAnswer: 'I booked the room.',
        steps: [],
      }),
      window: { startMs: 0, endMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis', reviewerDiscoveryPolicy: 'whole_trajectory' },
    });

    // Zero rule candidates still built a global-discovery bundle.
    expect(seen).not.toBeNull();
    expect(seen!.signals.length).toBe(0);
    expect(seen!.discoveryPolicy).toBe('whole_trajectory');
    expect(seen!.discoverableCategories.length).toBeGreaterThan(0);
    // The discovered finding survived the post gate and published.
    expect(result.findings.map((finding) => finding.categoryKey)).toContain('plan-step-omitted');
    // Counts are real and flow into the funnel/telemetry (not hardcoded 0).
    expect(result.modelDiscoveredCandidateCount).toBe(1);
    expect(result.discoveredCandidateCount).toBe(1);
    const funnel = summarizeDiagnosisFunnel(result);
    expect(funnel.candidate.modelDiscoveredCount).toBe(1);
    expect(funnel.candidate.mergedCount).toBe(1);
    expect(funnel.publication.publishedCount).toBe(1);
  });

  it('publishes a no-terminal-answer discovery under an unknown completion mode', async () => {
    const reviewer = discoveryReviewer((bundle) => [
      acceptDiscovery({
        entryId: 'd1',
        categoryKey: 'plan-step-omitted',
        supportingFactIds: [bundle.facts[0]!.factId],
        statement: 'The agent never returned a final answer.',
      }),
    ]);
    const { diagnose, env } = buildDiagnose(reviewer);
    const result = await diagnose({
      // Default completionMode is `unknown`; the goal fact with no final answer
      // satisfies the plan-step-omitted family gate, so the discovery publishes.
      trajectory: trajectory({
        conversationId: 'conv-unknown-contract',
        userGoal: 'Finish the report.',
        steps: [{ kind: 'reasoning' }],
      }),
      window: { startMs: 0, endMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis', reviewerDiscoveryPolicy: 'whole_trajectory' },
    });
    expect(result.findings.map((finding) => finding.categoryKey)).toContain('plan-step-omitted');
  });

  it('exposes a rule candidate as a hint to the model', async () => {
    let seen: ReviewBundle | null = null;
    const reviewer: SignalReviewer = {
      async evaluate({ bundle }: { bundle: ReviewBundle }): Promise<ReviewOutput> {
        seen = bundle;
        return { verdicts: [], discoveries: [], reviewerRefs: ['test-visibility'], metadata: {} };
      },
    };
    const { diagnose, env } = buildDiagnose(reviewer);
    await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-visibility',
        userGoal: 'Fix the bug. Run the tests before saying done.',
        finalAnswer: 'Done, the bug is fixed.',
        steps: [{ kind: 'tool_call', toolName: 'apply_patch', outputPreview: 'Patch applied.' }],
        completionMode: 'either',
      }),
      window: { startMs: 0, endMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis', reviewerDiscoveryPolicy: 'whole_trajectory' },
    });
    expect(seen).not.toBeNull();
    // At least one rule hint reached the model call.
    expect(seen!.signals.length).toBeGreaterThan(0);
  });
});
