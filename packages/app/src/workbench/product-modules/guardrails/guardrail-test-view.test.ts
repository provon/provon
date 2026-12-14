import { describe, expect, it } from 'vitest';
import type { GuardrailPreviewResult } from '@provon/guardrails/preview';
import type { GuardrailDecision } from '@provon/guardrails/types';
import {
  blockExpectationReason,
  evaluationDraft,
  expectationVerdict,
  fingerprintGuardrailDraft,
  preferredTargetForRule,
  previewDeterminesBlock,
  resolveTestHeadline,
  summarizeCheckGroups,
} from './guardrail-test-view';

function decision(overrides: Partial<GuardrailDecision> = {}): GuardrailDecision {
  return {
    pluginId: 'provon.guard.word-list',
    action: 'audit',
    direction: 'input',
    ...overrides,
  };
}

function preview(overrides: Partial<GuardrailPreviewResult> = {}): GuardrailPreviewResult {
  return {
    outcome: 'allowed',
    blockingDecision: null,
    decisions: [],
    checks: [],
    finalText: '',
    ...overrides,
  };
}

describe('fingerprintGuardrailDraft', () => {
  it('is stable for equal policy slices regardless of key order', () => {
    const a = fingerprintGuardrailDraft({ mode: 'enforce', rules: [{ rule: 'pii' }] });
    const b = fingerprintGuardrailDraft({ rules: [{ rule: 'pii' }], mode: 'enforce' });
    expect(a).toBe(b);
  });

  it('changes when mode or rules change', () => {
    const base = fingerprintGuardrailDraft({ mode: 'audit', rules: [] });
    expect(fingerprintGuardrailDraft({ mode: 'enforce', rules: [] })).not.toBe(base);
    expect(fingerprintGuardrailDraft({ mode: 'audit', rules: [{ rule: 'pii' }] })).not.toBe(base);
  });
});

describe('evaluationDraft', () => {
  it('forces enforce for the simulation mode without mutating the draft', () => {
    const draft = {
      mode: 'audit',
      rules: [{ rule: 'pii' }],
      onEvaluationFailure: 'closed',
      parallelChecks: true,
    };
    const enforced = evaluationDraft(draft, 'enforce');
    expect(enforced.mode).toBe('enforce');
    expect(draft.mode).toBe('audit');
    expect(enforced.rules).toBe(draft.rules);
    // Evaluation policy fields must survive the mode override.
    expect(enforced.onEvaluationFailure).toBe('closed');
    expect(enforced.parallelChecks).toBe(true);
  });

  it('returns the live draft unchanged for current mode', () => {
    const draft = { mode: 'off', rules: [] };
    expect(evaluationDraft(draft, 'current')).toBe(draft);
  });
});

describe('previewDeterminesBlock', () => {
  it('treats an enforced block and an audit would-block as blocking', () => {
    expect(previewDeterminesBlock(preview({ outcome: 'blocked' }))).toBe(true);
    expect(
      previewDeterminesBlock(preview({ decisions: [decision({ wouldAction: 'block' })] })),
    ).toBe(true);
    expect(previewDeterminesBlock(preview())).toBe(false);
  });
});

describe('expectationVerdict', () => {
  it('returns null without an expectation or when evaluation is incomplete', () => {
    expect(expectationVerdict(preview(), 'any')).toBeNull();
    expect(expectationVerdict(preview({ outcome: 'not_evaluated' }), 'block')).toBeNull();
  });

  it('judges block expectations against the blocked outcome', () => {
    expect(expectationVerdict(preview({ outcome: 'blocked' }), 'block')).toBe('met');
    expect(expectationVerdict(preview(), 'block')).toBe('unmet');
  });

  it('counts an audit would-block as satisfying a block expectation', () => {
    const wouldBlock = preview({
      decisions: [decision({ action: 'audit', wouldAction: 'block' })],
    });
    expect(expectationVerdict(wouldBlock, 'block')).toBe('met');
    expect(expectationVerdict(wouldBlock, 'allow')).toBe('unmet');
  });

  it('judges allow expectations against non-blocking outcomes', () => {
    expect(expectationVerdict(preview(), 'allow')).toBe('met');
    expect(expectationVerdict(preview({ outcome: 'blocked' }), 'allow')).toBe('unmet');
  });
});

describe('blockExpectationReason', () => {
  it('reports enforced blocks directly', () => {
    expect(blockExpectationReason(preview({ outcome: 'blocked' }), 'enforce')).toBe('blocked');
  });

  it('attributes an allowed would-block to project Audit when the evaluated mode is audit', () => {
    const wouldBlock = preview({
      decisions: [decision({ action: 'audit', wouldAction: 'block' })],
    });
    expect(blockExpectationReason(wouldBlock, 'audit')).toBe('project-audit');
  });

  it('attributes a would-block under Enforce to a rule-level Audit action', () => {
    const wouldBlock = preview({
      decisions: [decision({ action: 'audit', wouldAction: 'block' })],
    });
    expect(blockExpectationReason(wouldBlock, 'enforce')).toBe('rule-audit');
  });

  it('falls back to a generic reason when the Audit cause is not identifiable', () => {
    const wouldBlock = preview({
      decisions: [decision({ action: 'block', wouldAction: 'block' })],
    });
    expect(blockExpectationReason(wouldBlock, 'enforce')).toBe('not-enforced');
  });

  it('returns not-enforced when there is no blocking determination', () => {
    expect(blockExpectationReason(preview(), 'enforce')).toBe('not-enforced');
  });
});

describe('resolveTestHeadline', () => {
  it('reports the blocking plugin', () => {
    const result = resolveTestHeadline(
      preview({
        outcome: 'blocked',
        blockingDecision: decision({ pluginId: 'provon.guard.secret-leak', action: 'block' }),
      }),
    );
    expect(result).toMatchObject({ kind: 'blocked', pluginId: 'provon.guard.secret-leak' });
  });

  it('treats an allowed outcome with wouldAction block as would_block, not allowed', () => {
    const result = resolveTestHeadline(
      preview({
        decisions: [decision({ action: 'audit', wouldAction: 'block' })],
      }),
    );
    expect(result).toMatchObject({ kind: 'would_block', pluginIds: ['provon.guard.word-list'] });
  });

  it('keeps transform and audit distinctions for allowed outcomes', () => {
    expect(
      resolveTestHeadline(preview({ decisions: [decision({ action: 'transform' })] })).kind,
    ).toBe('transformed');
    expect(resolveTestHeadline(preview({ decisions: [decision({ action: 'audit' })] })).kind).toBe(
      'audited',
    );
    expect(resolveTestHeadline(preview()).kind).toBe('allowed');
  });

  it('flags incomplete evaluation', () => {
    expect(resolveTestHeadline(preview({ outcome: 'not_evaluated' })).kind).toBe('not_evaluated');
  });
});

describe('preferredTargetForRule', () => {
  it('maps the denylist rule to the tool-call target', () => {
    expect(preferredTargetForRule('tool_call_denylist')).toBe('tool_call');
  });

  it('returns null for rules without an unambiguous probe target', () => {
    expect(preferredTargetForRule('pii')).toBeNull();
    expect(preferredTargetForRule(null)).toBeNull();
  });
});

describe('summarizeCheckGroups', () => {
  it('counts every group and the total', () => {
    expect(
      summarizeCheckGroups([
        'attention',
        'attention',
        'match',
        'pass',
        'unavailable',
        'unavailable',
      ]),
    ).toEqual({ total: 6, attention: 2, match: 1, pass: 1, unavailable: 2 });
  });

  it('returns zeros for an empty list', () => {
    expect(summarizeCheckGroups([])).toEqual({
      total: 0,
      attention: 0,
      match: 0,
      pass: 0,
      unavailable: 0,
    });
  });
});
