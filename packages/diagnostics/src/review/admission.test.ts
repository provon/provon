import { describe, expect, it } from 'vitest';
import { admitReviewVerdicts } from './admission.js';
import { makeReviewBundle } from '../__fixtures__/review-bundle.js';
import { closedEvidence, SUPPORTED_CASE_ASSESSMENT } from '../__fixtures__/evidence-assessment.js';
import type { SignalVerdict } from './schema.js';

/**
 * A fully-supported `reclassified` verdict for sig-2 (tool-result-misread),
 * targeting the given category key (omitted entirely when undefined). Every
 * other admission requirement is satisfied so the only behavior under test is
 * the reclassification authorization gate.
 */
function reclassifyVerdict(categoryKey: string | undefined): SignalVerdict {
  return {
    signalId: 'sig-2',
    disposition: 'reclassified',
    ...(categoryKey ? { categoryKey } : {}),
    supportingFactIds: ['fact:0', 'fact:1'],
    contradictingFactIds: [],
    causalRole: 'independent',
    parentSignalId: null,
    findingStatement: 'The cited facts establish the observed diagnostic issue.',
    caseAssessment: SUPPORTED_CASE_ASSESSMENT,
    evidence: closedEvidence(),
  };
}

/** signalId -> facts inside that signal's own evidence closure. */
const signalFactIds = new Map([
  ['sig-1', ['fact:1']],
  ['sig-2', ['fact:0', 'fact:1']],
]);

describe('review admission: reclassification authorization', () => {
  it('admits a reclassification to an allowed target and carries the new category', () => {
    const [admission] = admitReviewVerdicts(
      [reclassifyVerdict('invalid-tool-precondition')],
      makeReviewBundle(),
      signalFactIds,
    );

    expect(admission).toMatchObject({ admitted: true, reason: 'ok' });
    expect(admission.draft?.categoryKey).toBe('invalid-tool-precondition');
  });

  it('rejects a reclassification to a builtin type outside allowedReclassifyTo', () => {
    const [admission] = admitReviewVerdicts(
      [reclassifyVerdict('runtime-interruption')],
      makeReviewBundle(),
      signalFactIds,
    );

    expect(admission).toEqual({ admitted: false, reason: 'category_not_allowed' });
  });

  it('rejects a reclassified verdict that names no categoryKey', () => {
    const [admission] = admitReviewVerdicts(
      [reclassifyVerdict(undefined)],
      makeReviewBundle(),
      signalFactIds,
    );

    expect(admission).toEqual({ admitted: false, reason: 'category_not_allowed' });
  });
});
