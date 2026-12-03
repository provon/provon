import { describe, expect, it } from 'vitest';

import { runCasesIsolated } from './case-execution.js';

describe('runCasesIsolated', () => {
  it('records a succeeded outcome and its result for every clean case', async () => {
    const run = await runCasesIsolated(['case-a', 'case-b'], async (caseId) => ({
      id: caseId,
      value: caseId.toUpperCase(),
    }));
    expect(run.stats).toEqual({ attempted: 2, succeeded: 2, failed: 0, skipped: 0 });
    expect(run.outcomes.map((o) => o.caseId)).toEqual(['case-a', 'case-b']);
    expect(run.outcomes[0]).toMatchObject({ status: 'succeeded', result: { id: 'case-a' } });
  });

  it('isolates a single throwing case: the other successful submissions are retained', async () => {
    const seen: string[] = [];
    const run = await runCasesIsolated(['good-1', 'boom', 'good-2'], async (caseId) => {
      seen.push(caseId);
      if (caseId === 'boom') throw new Error('detonated');
      return { id: caseId };
    });
    // The loop continued after the failure and processed good-2.
    expect(seen).toEqual(['good-1', 'boom', 'good-2']);
    expect(run.stats).toEqual({ attempted: 3, succeeded: 2, failed: 1, skipped: 0 });
    const failed = run.outcomes.find((o) => o.caseId === 'boom')!;
    expect(failed.status).toBe('failed');
    expect(failed.error).toBe('detonated');
    expect(failed.result).toBeNull();
    // The two good cases still produced results.
    expect(run.outcomes.filter((o) => o.status === 'succeeded')).toHaveLength(2);
  });

  it('classifies a { skip: reason } result as skipped without throwing', async () => {
    const run = await runCasesIsolated(['run-me', 'skip-me', 'run-me-too'], async (caseId) => {
      if (caseId === 'skip-me') return { skip: 'precondition-not-met' };
      return { id: caseId };
    });
    expect(run.stats).toEqual({ attempted: 2, succeeded: 2, failed: 0, skipped: 1 });
    const skipped = run.outcomes.find((o) => o.caseId === 'skip-me')!;
    expect(skipped.status).toBe('skipped');
    expect(skipped.error).toBe('precondition-not-met');
    expect(skipped.result).toBeNull();
  });

  it('stringifies a non-Error throw into the failure reason', async () => {
    const run = await runCasesIsolated(['weird'], async () => {
      throw 'plain-string-failure';
    });
    expect(run.stats.failed).toBe(1);
    expect(run.outcomes[0]!.error).toBe('plain-string-failure');
  });
});
