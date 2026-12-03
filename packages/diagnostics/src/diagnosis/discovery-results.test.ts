import { describe, expect, it } from 'vitest';
import {
  diagnosticCatalogFixture,
  diagnosticDefinitionFixture,
} from '../__fixtures__/diagnostic-definition.js';
import { makeConversation } from '../detectors/__fixtures__/conversation-input.js';
import type { DiscoveryAdmission, DiscoveryProposal, EvidenceFact } from '../review/schema.js';
import { materializeDiscoveries } from './discovery-results.js';

function proposal(overrides: Partial<DiscoveryProposal> = {}): DiscoveryProposal {
  return {
    entryId: 'discovery-1',
    decision: 'accept',
    categoryKey: 'runtime-interruption',
    supportingFactIds: ['fact:0'],
    contradictingFactIds: [],
    caseAssessment: 'supported_issue_present',
    evidence: {
      missingFactIds: [],
      normalExplanation: null,
      normalExplanationRuledOut: true,
      evidenceSufficiency: 'sufficient',
    },
    causalRole: 'independent',
    parentRefId: null,
    statement: 'Runtime stopped',
    criterionIds: [],
    rootCause: 'Runtime failure',
    reason: 'Observed failure',
    confidence: 0.8,
    stage: 'global_discovery',
    ...overrides,
  };
}

function fact(factId: string, sourceEventId: string): EvidenceFact {
  return {
    factId,
    kind: 'error',
    polarity: 'supporting',
    evidenceRole: 'runtime_error',
    title: null,
    content: null,
    sequence: null,
    sourceEventId,
    evidenceRefs: [],
  };
}

const catalog = diagnosticCatalogFixture([diagnosticDefinitionFixture('runtime-interruption')]);

describe('discovery result materialization', () => {
  it('creates a system-owned published signal from an admitted proposal', () => {
    const admissions: DiscoveryAdmission[] = [
      {
        admitted: true,
        reason: 'ok',
        draft: {
          categoryKey: 'runtime-interruption',
          evidenceFactIds: ['fact:0'],
          contradictingFactIds: [],
          causalRole: 'independent',
          parentSignalId: null,
          statement: 'Runtime stopped',
        },
      },
    ];
    const result = materializeDiscoveries({
      proposals: [proposal()],
      admissions,
      facts: [fact('fact:0', 'source-event')],
      trajectory: makeConversation(null, [
        {
          eventId: 'source-event',
          content: 'runtime failed',
          evidenceRefs: [
            {
              eventId: 'failure',
              traceId: 'trace-test',
              spanId: 'span-failure',
              stepIndex: 0,
              source: 'span',
            },
          ],
        },
      ]),
      catalog,
      admittedSignalIds: new Set(),
    });

    expect(result.admittedCount).toBe(1);
    expect(result.signals[0]?.decision).toEqual({ status: 'confirmed', source: 'review' });
    expect(result.signals[0]?.signal.id).not.toBe('discovery-1');
    expect(result.signals[0]?.signal.evidenceRefs[0]?.eventId).toBe('failure');

    // C4 regression: metadata.review must not carry a stray `attribution` key
    // (it previously duplicated supportingFactIds as a fact-id list, which is the
    // wrong semantics — attribution lives on the top-level signal).
    const reviewMeta = result.signals[0]?.signal.metadata.review as Record<string, unknown>;
    expect(reviewMeta).not.toHaveProperty('attribution');
    expect(reviewMeta.supportingFactIds).toEqual(['fact:0']);
    expect(result.signals[0]?.signal.attribution).toBe('agent');
  });

  it('separates rejected accepted-proposals from model-declined proposals', () => {
    const result = materializeDiscoveries({
      proposals: [proposal(), proposal({ entryId: 'discovery-2', decision: 'abstain' })],
      admissions: [
        { admitted: false, reason: 'missing_evidence' },
        { admitted: false, reason: 'declined' },
      ],
      facts: [],
      trajectory: makeConversation(null, []),
      catalog,
      admittedSignalIds: new Set(),
    });

    expect(result.postGateRejected).toBe(1);
    expect(result.declined).toBe(1);
    expect(result.signals).toEqual([]);
  });
});
