import { describe, expect, it } from 'vitest';
import { evaluateMcpAccess, type McpAccessPolicy, type McpPrincipal } from './policies.js';

const principal: McpPrincipal = { kind: 'user', ref: 'user_1' };

function policy(overrides: Partial<McpAccessPolicy> = {}): McpAccessPolicy {
  return {
    id: 'pol_1',
    projectId: 'proj_1',
    effect: 'allow',
    priority: 100,
    principal,
    serverIds: null,
    toolNames: null,
    actions: ['read', 'invoke'],
    createdBy: null,
    ...overrides,
  };
}

describe('evaluateMcpAccess — default deny', () => {
  it('denies when no policy matches the principal', () => {
    const other: McpAccessPolicy[] = [policy({ principal: { kind: 'user', ref: 'user_2' } })];
    const decision = evaluateMcpAccess(other, {
      principal,
      serverIds: null,
      toolNames: null,
      action: 'invoke',
    });
    expect(decision.outcome).toBe('deny');
    if (decision.outcome === 'deny') expect(decision.reason).toBe('no_matching_policy');
  });

  it('denies when an allow exists but not for the requested action', () => {
    const policies = [policy({ actions: ['read'] })];
    const decision = evaluateMcpAccess(policies, {
      principal,
      serverIds: null,
      toolNames: null,
      action: 'invoke',
    });
    expect(decision.outcome).toBe('deny');
  });
});

describe('evaluateMcpAccess — allow', () => {
  it('allows when a matching allow covers the action (wildcard scopes)', () => {
    const decision = evaluateMcpAccess([policy()], {
      principal,
      serverIds: null,
      toolNames: null,
      action: 'invoke',
    });
    expect(decision.outcome).toBe('allow');
    if (decision.outcome === 'allow') {
      expect(decision.serverScope).toBe('all');
      expect(decision.toolScope).toBe('all');
    }
  });

  it('unions scoped allow policies into the concrete allowed set', () => {
    const policies = [
      policy({ id: 'a', serverIds: ['s1'], toolNames: ['t1'] }),
      policy({ id: 'b', serverIds: ['s2'], toolNames: ['t1', 't2'] }),
    ];
    const decision = evaluateMcpAccess(policies, {
      principal,
      serverIds: null,
      toolNames: null,
      action: 'invoke',
    });
    expect(decision.outcome).toBe('allow');
    if (decision.outcome === 'allow') {
      expect(decision.serverScope).toEqual(['s1', 's2']);
      expect(decision.toolScope).toEqual(['t1', 't2']);
    }
  });
});

describe('evaluateMcpAccess — deny-overrides', () => {
  it('a lower-priority deny beats a higher-priority allow', () => {
    const policies = [
      policy({ id: 'allow_high', effect: 'allow', priority: 200, toolNames: ['t1'] }),
      policy({ id: 'deny_low', effect: 'deny', priority: 1, toolNames: ['t1'] }),
    ];
    const decision = evaluateMcpAccess(policies, {
      principal,
      serverIds: null,
      toolNames: ['t1'],
      action: 'invoke',
    });
    expect(decision.outcome).toBe('deny');
    if (decision.outcome === 'deny') expect(decision.reason).toBe('explicit_deny');
  });

  it('a deny scoped to a different resource does not block an allowed one', () => {
    const policies = [
      policy({ id: 'allow', effect: 'allow', toolNames: ['t1'] }),
      policy({ id: 'deny', effect: 'deny', toolNames: ['t2'] }),
    ];
    const decision = evaluateMcpAccess(policies, {
      principal,
      serverIds: null,
      toolNames: ['t1'],
      action: 'invoke',
    });
    expect(decision.outcome).toBe('allow');
  });
});

describe('evaluateMcpAccess — narrowing only (no widening)', () => {
  it('rejects a request naming a tool outside the allow scope', () => {
    const policies = [policy({ id: 'allow', effect: 'allow', toolNames: ['t1'] })];
    const decision = evaluateMcpAccess(policies, {
      principal,
      serverIds: null,
      toolNames: ['t1', 't2'],
      action: 'invoke',
    });
    expect(decision.outcome).toBe('deny');
    if (decision.outcome === 'deny') expect(decision.reason).toBe('request_outside_allow');
  });

  it('honors an explicit narrow subset of an allowed tool set', () => {
    const policies = [policy({ id: 'allow', effect: 'allow', toolNames: ['t1', 't2', 't3'] })];
    const decision = evaluateMcpAccess(policies, {
      principal,
      serverIds: null,
      toolNames: ['t1', 't2'],
      action: 'invoke',
    });
    expect(decision.outcome).toBe('allow');
  });

  it('a wildcard allow scope cannot be widened by an out-of-scope server request', () => {
    // allow only on tools -> server scope still concrete from other policy; here tools wildcard, servers concrete.
    const policies = [policy({ id: 'allow', effect: 'allow', serverIds: ['s1'] })];
    const decision = evaluateMcpAccess(policies, {
      principal,
      serverIds: ['s1', 's2'],
      toolNames: null,
      action: 'invoke',
    });
    expect(decision.outcome).toBe('deny');
    if (decision.outcome === 'deny') expect(decision.reason).toBe('request_outside_allow');
  });
});

describe('evaluateMcpAccess — priority ordering', () => {
  it('records matched policies in descending priority order', () => {
    const policies = [
      policy({ id: 'p_low', priority: 1 }),
      policy({ id: 'p_mid', priority: 10 }),
      policy({ id: 'p_high', priority: 100 }),
    ];
    const decision = evaluateMcpAccess(policies, {
      principal,
      serverIds: null,
      toolNames: null,
      action: 'invoke',
    });
    expect(decision.outcome).toBe('allow');
    if (decision.outcome === 'allow') {
      expect(decision.matchedPolicyIds).toEqual(['p_high', 'p_mid', 'p_low']);
    }
  });
});
