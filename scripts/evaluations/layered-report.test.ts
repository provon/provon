import { describe, expect, it } from 'vitest';

import type { DiagnosisStageCounters } from '../../packages/diagnostics/src/diagnosis/telemetry.ts';
import type { AtdSubmissionEntry } from './submission-export.js';
import type { BenchmarkScoreLike } from './scorer-client.js';
import { buildLayeredReport } from './layered-report.js';

function funnel(): DiagnosisStageCounters {
  return {
    profile: 'rule-signals',
    candidate: { ruleCount: 9, modelDiscoveredCount: 1, mergedCount: 10 },
    mechanicalGate: {
      filteredCount: 4,
      verifiedCount: 6,
      weakLeadWithheldCount: 2,
      withheldReasons: {},
    },
    publication: {
      publishedCount: 2,
      deterministicPublishedCount: 2,
      leadCount: 1,
      leadReasons: {},
      postFilteredCount: 0,
      rejectionReasons: {},
    },
  };
}

function submission(caseId: string, statuses: Array<'confirmed' | 'lead'>): AtdSubmissionEntry {
  return {
    caseId,
    findings: statuses.map((status, index) => ({
      type: 'unsupported-claim',
      stage: 'final-answer',
      attribution: 'agent',
      summary: `finding-${index}`,
      reason: 'reason',
      evidence: [],
      ...(status === 'lead' ? { status: 'lead' as const } : {}),
    })),
  };
}

function scoreWithCases(cases: BenchmarkScoreLike['cases']): BenchmarkScoreLike {
  return {
    confirmedPrecision: 0.5,
    confirmedRecall: 0.4,
    confirmedF1: 0.44,
    evidencePrecision: 0,
    evidenceRecall: 0,
    evidenceGroundingF1: 0,
    evidenceHitCount: 0,
    leadCount: 1,
    leadHitRate: 1,
    cleanConfirmedAccuracy: null,
    predictedFindingCount: 3,
    matchedFindingCount: 2,
    expectedFindingCount: 3,
    findingMatchPolicy: {
      admission: { minTextSimilarity: 0.25, minUngroundedTextSimilarity: 0.35 },
      assignment: {
        baseMatchWeight: 1e6,
        signalCountWeight: 10,
        evidenceHitWeight: 3,
        typeSimilarityWeight: 2,
        stageAgreementWeight: 1,
        attributionAgreementWeight: 1,
        textSimilarityWeight: 1,
        leadPenalty: 9e5,
      },
    },
    cases,
  };
}

describe('buildLayeredReport', () => {
  it('splits scorer matches into lead vs confirmed using only scorer matches + our status tags', () => {
    // case-1: idx0 confirmed matched, idx1 lead matched. case-2: idx0 confirmed unmatched.
    const submissions = [
      submission('case-1', ['confirmed', 'lead']),
      submission('case-2', ['confirmed']),
    ];
    const score = scoreWithCases([
      {
        caseId: 'case-1',
        outcome: 'ok',
        expectedFindingCount: 2,
        predictedFindingCount: 2,
        matchedFindingCount: 2,
        matches: [{ predictedIndex: 0 }, { predictedIndex: 1 }],
      },
      {
        caseId: 'case-2',
        outcome: 'ok',
        expectedFindingCount: 1,
        predictedFindingCount: 1,
        matchedFindingCount: 0,
        matches: [],
      },
    ]);

    const report = buildLayeredReport(submissions, score, funnel());
    const byName = Object.fromEntries(report.layers.map((l) => [l.layer, l]));

    // candidate/verified are funnel accounting — no scorer P/R fabricated.
    expect(byName.candidate).toMatchObject({
      scoring: 'funnel-accounting-not-scored',
      submissionCount: 10,
      precision: null,
      recall: null,
      matchedCount: null,
    });
    expect(byName.verified).toMatchObject({
      scoring: 'funnel-accounting-not-scored',
      submissionCount: 6,
      precision: null,
      recall: null,
    });
    // lead: one submitted, one matched (from scorer matches); P/R left null.
    expect(byName.lead).toMatchObject({
      scoring: 'scored-by-official-scorer',
      submissionCount: 1,
      matchedCount: 1,
      precision: null,
      recall: null,
    });
    // confirmed: P/R come straight from the official scorer.
    expect(byName.confirmed).toMatchObject({
      scoring: 'scored-by-official-scorer',
      submissionCount: 2,
      matchedCount: 2,
      precision: 0.5,
      recall: 0.4,
    });
  });

  it('ignores score cases with no corresponding submission (failed/skipped) without matching them', () => {
    const submissions = [submission('only', ['confirmed'])];
    const score = scoreWithCases([
      {
        caseId: 'only',
        outcome: 'ok',
        expectedFindingCount: 1,
        predictedFindingCount: 1,
        matchedFindingCount: 0,
        matches: [],
      },
      // A case the scorer still lists but we never submitted (it failed).
      {
        caseId: 'failed-case',
        outcome: 'error',
        expectedFindingCount: 1,
        predictedFindingCount: 0,
        matchedFindingCount: 0,
        matches: [],
      },
    ]);
    const report = buildLayeredReport(submissions, score, funnel());
    const byName = Object.fromEntries(report.layers.map((l) => [l.layer, l]));
    expect(byName.lead!.submissionCount).toBe(0);
    expect(byName.confirmed!.submissionCount).toBe(1);
  });
});
