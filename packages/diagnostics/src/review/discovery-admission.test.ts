import { describe, expect, it } from 'vitest';
import { diagnoseConversation } from '../diagnosis/index.js';
import { builtinDiagnosticCatalog } from '../detectors/catalog.js';
import { trajectory } from '../detectors/__fixtures__/trajectory.js';
import { detectorEnvironmentFixture } from '../__fixtures__/detector-environment.js';
import { admitDiscoveries } from './discovery-admission.js';
import type { DiagnosisAssessment, DiscoveryProposal, ReviewBundle } from './schema.js';
import type { ProposalEvidenceAssessment } from './schema.js';
import type { DiagnosticTrajectory } from '../trajectory/model.js';

function closedEvidence(
  overrides: Partial<ProposalEvidenceAssessment> = {},
): ProposalEvidenceAssessment {
  return {
    missingFactIds: [],
    normalExplanation: null,
    normalExplanationRuledOut: true,
    evidenceSufficiency: 'sufficient',
    ...overrides,
  };
}

/** A bundle whose only citable fact is `fact:0`. */
function bundleWithFactZero(): ReviewBundle {
  return {
    conversationId: 'conv-postgate',
    facts: [
      {
        factId: 'fact:0',
        kind: 'tool_result',
        polarity: 'supporting',
        evidenceRole: 'tool_result',
        title: 'Tool result',
        content: 'one row',
        sequence: 1,
        sourceEventId: 'event-0',
        evidenceRefs: [],
      },
      {
        factId: 'fact:1',
        kind: 'assistant_message',
        polarity: 'supporting',
        evidenceRole: 'claim',
        title: 'Assistant claim',
        content: 'The result is two rows.',
        sequence: 2,
        sourceEventId: 'event-1',
        evidenceRefs: [],
      },
      {
        factId: 'fact:2',
        kind: 'tool_call',
        polarity: 'supporting',
        evidenceRole: 'operation_call',
        title: 'Tool call',
        content: '{"entity_id":"entity-1"}',
        sequence: 3,
        sourceEventId: 'event-2',
        evidenceRefs: [],
      },
    ],
    trajectoryContext: {
      originalMessageCount: 1,
      detailedMessageCount: 1,
      segmentCount: 0,
      contentChars: 7,
      truncatedMessageCount: 0,
      items: [],
    },
    signals: [],
    signalEvidenceLinks: [],
    structuralRelations: [],
    policyVersion: 'review-v2',
    discoveryPolicy: 'whole_trajectory',
    discoverableCategories: builtinDiagnosticCatalog.list().map((definition) => ({
      type: definition.type,
      label: definition.label,
      description: definition.description,
    })),
  };
}

function proposal(overrides: Partial<DiscoveryProposal> = {}): DiscoveryProposal {
  return {
    entryId: 'd1',
    decision: 'accept',
    categoryKey: 'plan-step-omitted',
    supportingFactIds: ['fact:0'],
    contradictingFactIds: [],
    causalRole: 'independent',
    parentRefId: null,
    statement: 'The agent finalized before verifying the request was satisfied.',
    criterionIds: [],
    proofMode: 'contradiction',
    rootCause: null,
    reason: 'Cited boundary fact shows an unconfirmed completion.',
    confidence: 0.9,
    stage: 'global_discovery',
    caseAssessment: 'supported_issue_present',
    evidence: closedEvidence(),
    ...overrides,
  };
}

function criteriaBundle(
  overrides: Partial<NonNullable<ReviewBundle['taskCriteria']>> = {},
): ReviewBundle {
  const base = bundleWithFactZero();
  return {
    ...base,
    taskCriteria: {
      goal: 'Complete the requested task.',
      explicitConstraints: [],
      requiredOutcomes: [
        {
          id: 'criterion:goal',
          statement: 'Complete the requested task.',
          sourceFactIds: ['fact:0'],
          source: 'user',
        },
      ],
      requiredActions: [],
      completionMode: 'final-message',
      runEnded: true,
      coverageComplete: true,
      ...overrides,
    },
  };
}

function violatedAssessment(bundle: ReviewBundle): DiagnosisAssessment {
  return {
    taskCriteria: bundle.taskCriteria!,
    caseAssessment: 'supported_issue_present',
    criterionAssessments: [
      {
        criterionId: 'criterion:goal',
        status: 'violated',
        supportingFactIds: ['fact:0'],
        contradictingFactIds: [],
        missingEvidenceRequirements: [],
        strongestNormalExplanation: null,
        normalExplanationRuledOut: true,
      },
    ],
  };
}

async function realConversation(): Promise<DiagnosticTrajectory> {
  const env = detectorEnvironmentFixture();
  const baseline = await diagnoseConversation(
    {
      trajectory: trajectory({
        conversationId: 'conv-postgate',
        userGoal: 'Book the room.',
        finalAnswer: 'Booked.',
        steps: [],
      }),
      window: { fromMs: 0, toMs: 10_000 },
      options: { env, profile: 'rule-signals' },
    },
    { catalog: builtinDiagnosticCatalog, env },
  );
  return baseline.conversation;
}

describe('post-publication gate v3 evidence requirements', () => {
  it('admits a fully closed, supported proposal', async () => {
    const conversation = await realConversation();
    const [admission] = admitDiscoveries([proposal()], {
      bundle: bundleWithFactZero(),
      catalog: builtinDiagnosticCatalog,
      trajectory: conversation,
      env: detectorEnvironmentFixture(),
      admittedSignalIds: new Set(),
      acceptedRuleFindings: [],
    });
    expect(admission.admitted).toBe(true);
    expect(admission.reason).toBe('ok');
  });

  it('fails closed when caseAssessment is absent (legacy v2 response)', async () => {
    const conversation = await realConversation();
    // Simulate a v2 response: the parser defaults caseAssessment to
    // `insufficient_information` and leaves evidence open. The gate must not admit.
    const legacy = proposal({
      caseAssessment: 'insufficient_information',
      evidence: closedEvidence({
        normalExplanationRuledOut: false,
        evidenceSufficiency: 'insufficient',
      }),
    });
    const [admission] = admitDiscoveries([legacy], {
      bundle: bundleWithFactZero(),
      catalog: builtinDiagnosticCatalog,
      trajectory: conversation,
      env: detectorEnvironmentFixture(),
      admittedSignalIds: new Set(),
      acceptedRuleFindings: [],
    });
    expect(admission.admitted).toBe(false);
    expect(admission.reason).toBe('assessment_not_supported');
  });

  it('rejects a supported proposal that still reports missing evidence', async () => {
    const conversation = await realConversation();
    const [admission] = admitDiscoveries(
      [proposal({ evidence: closedEvidence({ missingFactIds: ['fact:7'] }) })],
      {
        bundle: bundleWithFactZero(),
        catalog: builtinDiagnosticCatalog,
        trajectory: conversation,
        env: detectorEnvironmentFixture(),
        admittedSignalIds: new Set(),
        acceptedRuleFindings: [],
      },
    );
    expect(admission.admitted).toBe(false);
    expect(admission.reason).toBe('incomplete_evidence');
  });

  it('rejects a supported proposal when the normal explanation was not ruled out', async () => {
    const conversation = await realConversation();
    const [admission] = admitDiscoveries(
      [
        proposal({
          evidence: closedEvidence({
            normalExplanation: 'The short narration fully answered the goal.',
            normalExplanationRuledOut: false,
          }),
        }),
      ],
      {
        bundle: bundleWithFactZero(),
        catalog: builtinDiagnosticCatalog,
        trajectory: conversation,
        env: detectorEnvironmentFixture(),
        admittedSignalIds: new Set(),
        acceptedRuleFindings: [],
      },
    );
    expect(admission.admitted).toBe(false);
    expect(admission.reason).toBe('normal_explanation_unruled');
  });

  it('rejects a supported proposal judged evidence-insufficient', async () => {
    const conversation = await realConversation();
    const [admission] = admitDiscoveries(
      [proposal({ evidence: closedEvidence({ evidenceSufficiency: 'insufficient' }) })],
      {
        bundle: bundleWithFactZero(),
        catalog: builtinDiagnosticCatalog,
        trajectory: conversation,
        env: detectorEnvironmentFixture(),
        admittedSignalIds: new Set(),
        acceptedRuleFindings: [],
      },
    );
    expect(admission.admitted).toBe(false);
    expect(admission.reason).toBe('insufficient_evidence');
  });

  it('admits a criterion-linked contradiction only when the criterion is violated', async () => {
    const conversation = await realConversation();
    const bundle = criteriaBundle();
    const [admission] = admitDiscoveries(
      [proposal({ criterionIds: ['criterion:goal'], proofMode: 'contradiction' })],
      {
        bundle,
        catalog: builtinDiagnosticCatalog,
        trajectory: conversation,
        env: detectorEnvironmentFixture(),
        admittedSignalIds: new Set(),
        acceptedRuleFindings: [],
        diagnosisAssessment: violatedAssessment(bundle),
      },
    );
    expect(admission.admitted).toBe(true);
  });

  it('rejects omission proof when completion mode or coverage is not authoritative', async () => {
    const conversation = await realConversation();
    const bundle = criteriaBundle({ completionMode: 'unknown', coverageComplete: false });
    const [admission] = admitDiscoveries(
      [proposal({ criterionIds: ['criterion:goal'], proofMode: 'omission' })],
      {
        bundle,
        catalog: builtinDiagnosticCatalog,
        trajectory: conversation,
        env: detectorEnvironmentFixture(),
        admittedSignalIds: new Set(),
        acceptedRuleFindings: [],
        diagnosisAssessment: violatedAssessment(bundle),
      },
    );
    expect(admission).toEqual({ admitted: false, reason: 'omission_not_provable' });
  });

  it('preserves Context v1 evidence-first discovery when TaskCriteria is present', async () => {
    const conversation = await realConversation();
    const bundle = criteriaBundle({ completionMode: 'unknown', coverageComplete: false });
    const [admission] = admitDiscoveries([proposal({ criterionIds: [], proofMode: undefined })], {
      bundle,
      catalog: builtinDiagnosticCatalog,
      trajectory: conversation,
      env: detectorEnvironmentFixture(),
      admittedSignalIds: new Set(),
      acceptedRuleFindings: [],
      diagnosisAssessment: {
        ...violatedAssessment(bundle),
        caseAssessment: 'insufficient_information',
        criterionAssessments: violatedAssessment(bundle).criterionAssessments.map((item) => ({
          ...item,
          status: 'unknown' as const,
          normalExplanationRuledOut: false,
        })),
      },
    });
    expect(admission.admitted).toBe(true);
  });

  it('rejects criteria opt-in without proofMode instead of falling back to evidence-first discovery', async () => {
    const conversation = await realConversation();
    const bundle = criteriaBundle();
    const [admission] = admitDiscoveries(
      [proposal({ criterionIds: ['criterion:goal'], proofMode: undefined })],
      {
        bundle,
        catalog: builtinDiagnosticCatalog,
        trajectory: conversation,
        env: detectorEnvironmentFixture(),
        admittedSignalIds: new Set(),
        acceptedRuleFindings: [],
        diagnosisAssessment: violatedAssessment(bundle),
      },
    );
    expect(admission).toEqual({ admitted: false, reason: 'missing_criterion' });
  });

  it('enforces discovery-specific required evidence roles', async () => {
    const conversation = await realConversation();
    const bundle = bundleWithFactZero();
    const [missingClaim] = admitDiscoveries(
      [proposal({ categoryKey: 'tool-result-misread', supportingFactIds: ['fact:0'] })],
      {
        bundle,
        catalog: builtinDiagnosticCatalog,
        trajectory: conversation,
        env: detectorEnvironmentFixture(),
        admittedSignalIds: new Set(),
        acceptedRuleFindings: [],
      },
    );
    expect(missingClaim).toEqual({ admitted: false, reason: 'missing_evidence' });

    const [complete] = admitDiscoveries(
      [proposal({ categoryKey: 'tool-result-misread', supportingFactIds: ['fact:0', 'fact:1'] })],
      {
        bundle,
        catalog: builtinDiagnosticCatalog,
        trajectory: conversation,
        env: detectorEnvironmentFixture(),
        admittedSignalIds: new Set(),
        acceptedRuleFindings: [],
      },
    );
    expect(complete.admitted).toBe(true);
  });

  it('requires an actual operation and structured entity state for policy discovery', async () => {
    const conversation = await realConversation();
    const bundle = bundleWithFactZero();
    const [missingOperation] = admitDiscoveries(
      [
        proposal({
          categoryKey: 'invalid-tool-precondition',
          supportingFactIds: ['fact:0', 'fact:1'],
        }),
      ],
      {
        bundle,
        catalog: builtinDiagnosticCatalog,
        trajectory: conversation,
        env: detectorEnvironmentFixture(),
        admittedSignalIds: new Set(),
        acceptedRuleFindings: [],
      },
    );
    expect(missingOperation).toEqual({ admitted: false, reason: 'missing_required_evidence' });

    const [complete] = admitDiscoveries(
      [
        proposal({
          categoryKey: 'invalid-tool-precondition',
          supportingFactIds: ['fact:0', 'fact:2'],
        }),
      ],
      {
        bundle,
        catalog: builtinDiagnosticCatalog,
        trajectory: conversation,
        env: detectorEnvironmentFixture(),
        admittedSignalIds: new Set(),
        acceptedRuleFindings: [],
      },
    );
    expect(complete.admitted).toBe(true);
  });

  it('merges a downstream discovery whose evidence is covered by its admitted parent', async () => {
    const conversation = await realConversation();
    const bundle = bundleWithFactZero();
    const admissions = admitDiscoveries(
      [
        proposal({ entryId: 'root', supportingFactIds: ['fact:0', 'fact:1'] }),
        proposal({
          entryId: 'child',
          causalRole: 'consequence',
          parentRefId: 'root',
          supportingFactIds: ['fact:1'],
        }),
      ],
      {
        bundle,
        catalog: builtinDiagnosticCatalog,
        trajectory: conversation,
        env: detectorEnvironmentFixture(),
        admittedSignalIds: new Set(),
        acceptedRuleFindings: [],
      },
    );
    expect(admissions[0]!.admitted).toBe(true);
    expect(admissions[1]).toEqual({ admitted: false, reason: 'duplicate' });
  });

  it('still rejects an out-of-scope contradicting fact id', async () => {
    const conversation = await realConversation();
    const [admission] = admitDiscoveries([proposal({ contradictingFactIds: ['fact:999'] })], {
      bundle: bundleWithFactZero(),
      catalog: builtinDiagnosticCatalog,
      trajectory: conversation,
      env: detectorEnvironmentFixture(),
      admittedSignalIds: new Set(),
      acceptedRuleFindings: [],
    });
    expect(admission.admitted).toBe(false);
    expect(admission.reason).toBe('fact_out_of_scope');
  });
});
