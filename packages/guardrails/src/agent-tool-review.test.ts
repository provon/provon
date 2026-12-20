import { describe, expect, it } from 'vitest';
import { actionHash } from './agent-tool-evidence.js';
import {
  guardReviewActionHashMatches,
  parseGuardReview,
  parseGuardReviewDecision,
  parseGuardReviewMode,
} from './agent-tool-review.js';
import { pendingToolCall } from './tool-action.js';

const action = pendingToolCall({
  toolName: 'Bash',
  arguments: { command: 'cat ~/.ssh/id_rsa' },
  cwd: '/workspace',
});

function body(overrides: Record<string, unknown> = {}) {
  return {
    status: 'completed',
    decision: 'deny',
    mode: 'enforce',
    cursor: 'cursor-1',
    matched: true,
    wouldBlock: true,
    wouldAsk: false,
    reason: 'secret read',
    rule: { pluginId: 'secret-access', action: 'block', category: 'data' },
    assessment: {
      outcome: 'deny',
      riskLevel: 'high',
      userAuthorization: 'none',
      pDeny: 0.91,
    },
    ...overrides,
  };
}

describe('parseGuardReviewDecision', () => {
  it.each(['allow', 'deny', 'ask'])('accepts %s', (value) => {
    expect(parseGuardReviewDecision(value)).toBe(value);
  });

  it.each(['maybe', '', 'ALLOW', null, undefined, 42, {}])('rejects %p', (value) => {
    expect(parseGuardReviewDecision(value)).toBeNull();
  });
});

describe('parseGuardReviewMode', () => {
  it('maps enforce and defaults every other value to off', () => {
    expect(parseGuardReviewMode('enforce')).toBe('enforce');
    expect(parseGuardReviewMode('off')).toBe('off');
    expect(parseGuardReviewMode('audit')).toBe('off');
    expect(parseGuardReviewMode(undefined)).toBe('off');
  });
});

describe('parseGuardReview', () => {
  it('normalizes the full wire response with defensive defaults', () => {
    const review = parseGuardReview(body());
    expect(review).toEqual({
      decision: 'deny',
      status: 'completed',
      mode: 'enforce',
      cursor: 'cursor-1',
      matched: true,
      wouldBlock: true,
      wouldAsk: false,
      reason: 'secret read',
      rule: { pluginId: 'secret-access', action: 'block', category: 'data' },
      assessment: {
        outcome: 'deny',
        riskLevel: 'high',
        userAuthorization: 'none',
        pDeny: 0.91,
      },
    });
  });

  it('normalizes sparse rule/assessment facts the way both hosts did', () => {
    const review = parseGuardReview(
      body({
        rule: {},
        assessment: { pDeny: 'high' },
        cursor: '',
        reason: '',
        status: '',
      }),
    );
    expect(review?.rule).toEqual({ pluginId: 'unknown', action: 'unknown' });
    expect(review?.assessment).toEqual({
      outcome: 'allow',
      riskLevel: 'unknown',
      userAuthorization: 'unknown',
      pDeny: 0,
    });
    expect(review?.cursor).toBeNull();
    expect(review?.reason).toBeNull();
    expect(review?.status).toBe('completed');
  });

  it('treats missing optional objects as null', () => {
    const review = parseGuardReview(body({ rule: null, assessment: null }));
    expect(review?.rule).toBeNull();
    expect(review?.assessment).toBeNull();
  });

  it('returns null for a missing or unrecognized decision', () => {
    expect(parseGuardReview(body({ decision: 'maybe' }))).toBeNull();
    expect(parseGuardReview(body({ decision: undefined }))).toBeNull();
  });

  it('returns null for a non-object body', () => {
    expect(parseGuardReview(null)).toBeNull();
    expect(parseGuardReview('nope')).toBeNull();
    expect(parseGuardReview(42)).toBeNull();
  });
});

describe('guardReviewActionHashMatches', () => {
  it('matches the hash of the reviewed action', async () => {
    const hash = await actionHash(action);
    await expect(guardReviewActionHashMatches(hash, action)).resolves.toBe(true);
  });

  it('rejects a foreign or missing echo', async () => {
    await expect(guardReviewActionHashMatches(`sha256:${'0'.repeat(64)}`, action)).resolves.toBe(
      false,
    );
    await expect(guardReviewActionHashMatches(undefined, action)).resolves.toBe(false);
  });
});
