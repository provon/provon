import { describe, expect, it } from 'vitest';
import { projectedResolutionStatus } from './sync-service.js';

describe('projectedResolutionStatus', () => {
  it('resolves only verified done work items', () => {
    expect(projectedResolutionStatus('unresolved', snapshot('done', 'verified'))).toBe('resolved');
    expect(projectedResolutionStatus('unresolved', snapshot('done', 'unverified'))).toBe(
      'awaiting_verification',
    );
  });

  it('marks a previously resolved Finding regressed when work resumes', () => {
    expect(projectedResolutionStatus('resolved', snapshot('doing'))).toBe('regressed');
    expect(projectedResolutionStatus('awaiting_verification', snapshot('todo'))).toBe('regressed');
  });

  it('returns canceled work to unresolved without changing unknown remote states', () => {
    expect(projectedResolutionStatus('awaiting_verification', snapshot('canceled'))).toBe(
      'unresolved',
    );
    expect(projectedResolutionStatus('resolved', snapshot('unknown'))).toBe('resolved');
  });
});

function snapshot(
  status: 'todo' | 'doing' | 'done' | 'canceled' | 'unknown',
  verification: 'verified' | 'unverified' = 'unverified',
) {
  return { status, verification } as const;
}
