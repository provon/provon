import { describe, expect, it } from 'vitest';

import type { FindingCandidate } from '../../packages/diagnostics/src/types.ts';
import { diagnoseConversation } from '../../packages/diagnostics/src/diagnosis/index.ts';
import { builtinDiagnosticCatalog } from '../../packages/diagnostics/src/detectors/catalog.ts';
import { trajectory } from '../../packages/diagnostics/src/detectors/__fixtures__/trajectory.js';
import { detectorEnvironmentFixture } from '../../packages/diagnostics/src/__fixtures__/detector-environment.js';
import type {
  DiscoveryProposal,
  ReviewBundle,
} from '../../packages/diagnostics/src/review/schema.ts';
import type { ReviewOutput } from '../../packages/diagnostics/src/review/review-response.js';
import type { SignalReviewer } from '../../packages/diagnostics/src/review/schema.js';
import {
  assertSubmissionRoundTrip,
  buildPredictedFinding,
  collectFindingEvidenceIds,
  reloadSubmissionJsonl,
  serializeSubmissionJsonl,
  type AtdSubmissionEntry,
} from './submission-export.js';

function discoveryReviewer(
  discoveries: DiscoveryProposal[] | ((bundle: ReviewBundle) => DiscoveryProposal[]),
): SignalReviewer {
  return {
    async evaluate({ bundle }: { bundle: ReviewBundle }): Promise<ReviewOutput> {
      return {
        verdicts: [],
        discoveries: typeof discoveries === 'function' ? discoveries(bundle) : discoveries,
        reviewerRefs: ['e2e-discovery'],
        metadata: { model: 'e2e' },
      };
    },
  };
}

function acceptDiscovery(overrides: Partial<DiscoveryProposal>): DiscoveryProposal {
  return {
    entryId: 'd1',
    decision: 'accept',
    categoryKey: 'unsupported-claim',
    supportingFactIds: ['fact:0', 'fact:1'],
    contradictingFactIds: [],
    causalRole: 'independent',
    parentRefId: null,
    statement: 'The final claim had no backing tool result.',
    criterionIds: [],
    proofMode: 'contradiction',
    rootCause: null,
    reason: 'Cited fact shows an unproven final claim.',
    confidence: 0.9,
    stage: 'global_discovery',
    ...overrides,
    caseAssessment: 'supported_issue_present',
    evidence: {
      missingFactIds: [],
      normalExplanation: null,
      normalExplanationRuledOut: true,
      evidenceSufficiency: 'sufficient',
    },
  };
}

function fakeFinding(
  id: string,
  categoryKey: string,
  extra: Record<string, unknown> = {},
): FindingCandidate {
  return {
    id,
    categoryKey,
    stage: 'final-answer',
    attribution: 'agent',
    title: 'Some finding',
    summary: 'summary',
    rootCauseSummary: null,
    suggestedFix: null,
    evidence: [],
    metadata: {},
    ...extra,
  } as unknown as FindingCandidate;
}

describe('ATD submission export', () => {
  it('E2E: model discovery -> direct projection -> serialize -> reload stays consistent', async () => {
    const env = detectorEnvironmentFixture();
    const deps = {
      catalog: builtinDiagnosticCatalog,
      reviewer: discoveryReviewer((bundle) => [
        acceptDiscovery({
          entryId: 'd1',
          supportingFactIds: bundle.facts.slice(0, 2).map((fact) => fact.factId),
        }),
      ]),
      env,
    };

    const result = await diagnoseConversation(
      {
        trajectory: trajectory({
          conversationId: 'conv-e2e-recon',
          userGoal: 'Compare prices of the X100 across vendors.',
          finalAnswer: 'The X100 costs $1000.',
          steps: [],
        }),
        window: { startMs: 0, endMs: 10_000 },
        options: {
          env,
          profile: 'reviewed-diagnosis',
          reviewerDiscoveryPolicy: 'whole_trajectory',
        },
      },
      deps,
    );

    // Zero rule candidates, exactly one model-discovered internal finding.
    expect(result.findings).toHaveLength(1);
    expect(result.modelDiscoveredCandidateCount).toBe(1);

    // The finding is projected verbatim — type/stage/attribution need no mapping.
    const knownEventIds = new Set<string>();
    const predictions = result.findings.map((finding) =>
      buildPredictedFinding(knownEventIds, finding),
    );
    expect(predictions).toHaveLength(1);
    expect(predictions[0]).toMatchObject({
      type: 'unsupported-claim',
      stage: 'final-answer',
      attribution: 'agent',
    });

    // Serialize to the ATD submission JSONL, then reload (scorer's view).
    const entry: AtdSubmissionEntry = {
      caseId: 'e2e-case',
      rootCauseFindingIndex: 0,
      findings: predictions,
    };
    const reloaded = reloadSubmissionJsonl(serializeSubmissionJsonl([entry]));
    expect(reloaded).toHaveLength(1);

    // The serialized entries round-trip to the scorer's reload view unchanged.
    assertSubmissionRoundTrip([entry], reloaded);
  });

  it('projects type/stage/attribution verbatim and filters evidence to known events', () => {
    const finding = fakeFinding('f1', 'unsupported-claim', {
      evidence: [{ location: { eventId: 'evt-1' } }, { location: { eventId: 'evt-unknown' } }],
    });
    const prediction = buildPredictedFinding(new Set(['evt-1']), finding);
    expect(prediction.type).toBe('unsupported-claim');
    expect(prediction.stage).toBe('final-answer');
    expect(prediction.attribution).toBe('agent');
    expect(prediction.evidence).toEqual([{ eventId: 'evt-1', role: 'anchor' }]);
  });

  // ---- P3 evidence anchoring ------------------------------------------------

  it('leads with the anchor and keeps related anchors in detector ref order', () => {
    // The detector chose the internal conclusive turn (assistant_10) as root and
    // arranged the related refs. Reconciliation does not re-rank: it leads
    // with rootCauseLocation and preserves the detector's related order,
    // keeping the first three ids.
    const finding = fakeFinding('f-loop', 'repetition-no-progress', {
      rootCauseLocation: { eventId: 'assistant_10' },
      evidence: [
        { location: { eventId: 'assistant_3' } },
        { location: { eventId: 'assistant_46' } },
        { location: { eventId: 'assistant_4' } },
        { location: { eventId: 'assistant_34' } },
      ],
    });
    const known = new Set([
      'assistant_3',
      'assistant_4',
      'assistant_10',
      'assistant_34',
      'assistant_46',
    ]);
    const prediction = buildPredictedFinding(known, finding);
    expect(prediction.evidence.map((e) => e.eventId)).toEqual([
      'assistant_10',
      'assistant_3',
      'assistant_46',
    ]);
    expect(prediction.evidence.map((e) => e.role)).toEqual(['anchor', 'related', 'related']);
  });

  it('resolves span ids to turn-level anchor ids and submits turn-level ids only', () => {
    const resolveEventId = (id: string) => (id === 'span-12' ? 'assistant_10' : id);
    const finding = fakeFinding('f-alias', 'unsupported-claim', {
      rootCauseLocation: { eventId: 'span-12' },
      evidence: [{ location: { eventId: 'span-12' } }],
    });
    const known = new Set(['assistant_10']);
    const prediction = buildPredictedFinding(known, finding, { resolveEventId });
    expect(prediction.evidence).toEqual([{ eventId: 'assistant_10', role: 'anchor' }]);
  });

  it('falls back to ref order when no event ranking is available', () => {
    const finding = fakeFinding('f-order', 'unsupported-claim', {
      evidence: [{ location: { eventId: 'first' } }, { location: { eventId: 'second' } }],
    });
    const known = new Set(['first', 'second']);
    const prediction = buildPredictedFinding(known, finding);
    expect(prediction.evidence.map((e) => e.eventId)).toEqual(['first', 'second']);
  });

  // ---- Evidence internal retention + semantic-priority export ---------------

  it('collectFindingEvidenceIds retains every referenced id internally and leads with the anchor', () => {
    const finding = fakeFinding('f-retain', 'repetition-no-progress', {
      rootCauseLocation: { eventId: 'anchor-1' },
      evidence: [
        { location: { eventId: 'ref-a' } },
        { location: { eventId: 'ref-b' } },
        { location: { eventId: 'ref-c' } },
        { location: { eventId: 'ref-d' } },
      ],
    });
    const { anchor, related } = collectFindingEvidenceIds(finding);
    expect(anchor).toBe('anchor-1');
    // Internal retention keeps ALL related refs (no export cap applied here).
    expect(related).toEqual(['ref-a', 'ref-b', 'ref-c', 'ref-d']);
  });

  it('export keeps the anchor plus only the first two known related ids, dropping unknowns', () => {
    const finding = fakeFinding('f-cap', 'repetition-no-progress', {
      rootCauseLocation: { eventId: 'anchor-1' },
      evidence: [
        { location: { eventId: 'ref-a' } },
        { location: { eventId: 'ref-b' } },
        { location: { eventId: 'ref-c' } },
        { location: { eventId: 'ref-d' } },
      ],
    });
    // Only anchor-1, ref-a and ref-c are known; ref-b/ref-d are filtered out.
    const known = new Set(['anchor-1', 'ref-a', 'ref-c']);
    const prediction = buildPredictedFinding(known, finding);
    expect(prediction.evidence.map((e) => e.eventId)).toEqual(['anchor-1', 'ref-a', 'ref-c']);
    expect(prediction.evidence.map((e) => e.role)).toEqual(['anchor', 'related', 'related']);
  });

  it('marks a lead finding with status="lead" and leaves confirmed findings unmarked', () => {
    const confirmed = fakeFinding('f-confirmed', 'unsupported-claim', { status: 'confirmed' });
    const lead = fakeFinding('f-lead', 'unsupported-claim', { status: 'lead' });
    expect(buildPredictedFinding(new Set(), confirmed).status).toBeUndefined();
    expect(buildPredictedFinding(new Set(), lead).status).toBe('lead');
  });
});
