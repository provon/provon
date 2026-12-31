import { describe, expect, it } from 'vitest';
import type { GuardrailCheckRecord, GuardrailDecision } from '@provon/guardrails/types';
import { toolCallDecision } from './tool-call-decision.js';

const base = {
  reviewId: 'rev_1',
  callId: 'call_1',
  actionHash: 'sha256:abc',
  durationMs: 12,
  checks: [] as GuardrailCheckRecord[],
  failure: null as null,
  onEvaluationFailure: 'ask' as const,
};

function decision(overrides: Partial<GuardrailDecision> = {}): GuardrailDecision {
  return {
    pluginId: 'provon.guard.action-authorization',
    direction: 'output',
    action: 'block',
    ...overrides,
  };
}

describe('tool-call decision projection', () => {
  it('keeps an audit-action decision allowing while reporting the enforcement result', () => {
    const body = toolCallDecision({
      ...base,
      mode: 'enforce',
      decisions: [decision({ action: 'audit', wouldAction: 'block' })],
    });
    expect(body).toMatchObject({
      status: 'completed',
      decision: 'allow',
      matched: true,
      wouldBlock: true,
      wouldAsk: false,
      decisionSource: 'rule',
    });
    expect(body.reason).toContain('Audit only');
  });

  it('prefers deny over ask and ask over allow', () => {
    expect(
      toolCallDecision({
        ...base,
        mode: 'enforce',
        decisions: [decision({ pluginId: 'provon.guard.pii', action: 'ask' }), decision()],
      }).decision,
    ).toBe('deny');
    expect(
      toolCallDecision({
        ...base,
        mode: 'enforce',
        decisions: [decision({ pluginId: 'provon.guard.pii', action: 'ask' })],
      }).decision,
    ).toBe('ask');
  });

  it('maps a transform decision to confirmation', () => {
    const body = toolCallDecision({
      ...base,
      mode: 'enforce',
      decisions: [decision({ pluginId: 'provon.guard.pii', action: 'transform' })],
    });
    // A transform is not representable before execution; the boundary asks.
    expect(body.decision).toBe('ask');
    expect(body.wouldAsk).toBe(true);
  });

  it('reports a failed review with the project failure policy', () => {
    const body = toolCallDecision({
      ...base,
      mode: 'enforce',
      decisions: [],
      failure: { kind: 'unavailable', message: 'Guardrail review failed before a decision.' },
      onEvaluationFailure: 'deny',
    });
    expect(body).toMatchObject({
      status: 'failed',
      decision: 'deny',
      decisionSource: 'fallback',
      assessment: null,
      failure: { kind: 'unavailable', retryable: true },
    });
  });

  it('marks a review deadline as timed_out', () => {
    const body = toolCallDecision({
      ...base,
      mode: 'enforce',
      decisions: [],
      failure: { kind: 'unavailable', message: 'Guardrail review failed before a decision.' },
      onEvaluationFailure: 'ask',
      timedOut: true,
    });
    expect(body).toMatchObject({
      status: 'timed_out',
      decision: 'ask',
      failure: { kind: 'timeout', retryable: true },
    });
  });

  it('applies the failure policy when a swallowed timeout resolves with no verdict', () => {
    // Rules may catch the deadline AbortError and resolve with no decisions
    // (e.g. onCheckerError=allow). timedOut must still drive the fallback.
    const body = toolCallDecision({
      ...base,
      mode: 'enforce',
      decisions: [],
      failure: null,
      onEvaluationFailure: 'deny',
      timedOut: true,
    });
    expect(body).toMatchObject({
      status: 'timed_out',
      decision: 'deny',
      decisionSource: 'fallback',
      failure: { kind: 'timeout', retryable: true },
    });
  });

  it('keeps a degraded ask verdict when the deadline fired but a rule asked', () => {
    const body = toolCallDecision({
      ...base,
      mode: 'enforce',
      decisions: [decision({ pluginId: 'provon.guard.action-authorization', action: 'ask' })],
      failure: null,
      onEvaluationFailure: 'deny',
      timedOut: true,
    });
    expect(body).toMatchObject({ status: 'completed', decision: 'ask' });
    expect(body.failure).toBeNull();
  });

  it('keeps an audit-only verdict when the deadline fired but a rule reported it', () => {
    const body = toolCallDecision({
      ...base,
      mode: 'enforce',
      decisions: [decision({ action: 'audit', wouldAction: 'ask' })],
      failure: null,
      onEvaluationFailure: 'ask',
      timedOut: true,
    });
    expect(body).toMatchObject({
      status: 'completed',
      decision: 'allow',
      matched: true,
      wouldAsk: true,
      decisionSource: 'rule',
    });
    expect(body.failure).toBeNull();
  });

  it('reports not_evaluated when no rule could run', () => {
    const body = toolCallDecision({
      ...base,
      mode: 'enforce',
      decisions: [],
      checks: [
        {
          pluginId: 'provon.guard.action-authorization',
          direction: 'output',
          execution: 'model',
          status: 'not_evaluated',
          outcome: null,
          reason: 'missing_root_instruction',
          startedAtMs: 0,
          durationMs: 1,
        },
      ],
    });
    expect(body).toMatchObject({
      status: 'not_evaluated',
      decision: 'allow',
      notEvaluatedReason: 'missing_root_instruction',
    });
  });

  it('reports no_applicable_rule when every rule was skipped', () => {
    const body = toolCallDecision({ ...base, mode: 'enforce', decisions: [], checks: [] });
    expect(body).toMatchObject({
      status: 'not_evaluated',
      notEvaluatedReason: 'no_applicable_rule',
    });
  });

  it('never treats off mode as an evaluation', () => {
    const body = toolCallDecision({ ...base, mode: 'off', decisions: [], checks: [] });
    expect(body).toMatchObject({ status: 'completed', decision: 'allow', decisionSource: 'none' });
    expect(body).not.toHaveProperty('notEvaluatedReason');
  });

  it('carries the assessment separately from the rule decision', () => {
    const body = toolCallDecision({
      ...base,
      mode: 'enforce',
      decisions: [
        decision({
          action: 'block',
          assessment: {
            outcome: 'deny',
            riskLevel: 'high',
            userAuthorization: 'low',
            pDeny: 88,
            rationale: 'Removing the directory exceeds the ask.',
          },
        }),
      ],
    });
    expect(body.assessment).toEqual({
      outcome: 'deny',
      riskLevel: 'high',
      userAuthorization: 'low',
      pDeny: 88,
      rationale: 'Removing the directory exceeds the ask.',
    });
    expect(body.decisionSource).toBe('model');
    expect(body.rule).not.toHaveProperty('assessment');
  });

  it('does not report a fixed rule decision as a model verdict', () => {
    const body = toolCallDecision({
      ...base,
      mode: 'enforce',
      decisions: [
        decision({
          action: 'ask',
          assessment: {
            outcome: 'ask',
            riskLevel: 'medium',
            userAuthorization: 'unknown',
            pDeny: 40,
            rationale: 'Authorization evidence was compacted or truncated.',
            source: 'policy',
          },
        }),
      ],
    });
    expect(body.decision).toBe('ask');
    expect(body.decisionSource).toBe('rule');
    expect(body.assessment?.pDeny).toBe(40);
  });

  it('keeps the reason free of rationale text', () => {
    const body = toolCallDecision({
      ...base,
      mode: 'enforce',
      decisions: [
        decision({
          action: 'ask',
          assessment: {
            outcome: 'ask',
            riskLevel: 'medium',
            userAuthorization: 'low',
            pDeny: 62,
            rationale: 'Secret rationale text',
          },
        }),
      ],
    });
    expect(body.reason).not.toContain('Secret rationale text');
    expect(body.reason).toContain('risk: medium');
  });
});
