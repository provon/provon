import { describe, expect, it } from 'vitest';
import type { RuleCapability } from './capability.js';
import { compatibleBindings, validateRule } from './resolve.js';
import type { Rule } from './rule.js';

/**
 * Test-local composition registry. The real registry is assembled by the
 * composition root; these three bindings mirror the planned executors and are
 * the only place domain ownership labels appear in this package's tests.
 */
const capabilities: readonly RuleCapability[] = [
  {
    bindingId: 'guard-enforcement',
    owner: 'guardrails',
    synchronous: true,
    triggers: ['tool_call_pre', 'model_request_pre', 'model_response_post'],
    actions: [{ verb: 'enforce' }, { verb: 'record', targets: ['telemetry', 'check_record'] }],
  },
  {
    bindingId: 'diagnostic-findings',
    owner: 'diagnostics',
    synchronous: false,
    triggers: ['conversation_settled', 'backfill'],
    actions: [
      { verb: 'record', targets: ['telemetry'] },
      { verb: 'emit', targets: ['findings'] },
    ],
  },
  {
    bindingId: 'memory-write',
    owner: 'memory',
    synchronous: false,
    triggers: ['conversation_settled', 'backfill'],
    actions: [
      { verb: 'record', targets: ['telemetry'] },
      { verb: 'write', targets: ['memory'] },
    ],
  },
];

const guardRule: Rule = {
  id: 'rule-pii-block-001',
  enabled: true,
  trigger: 'tool_call_pre',
  match: { channels: ['tool'], directions: ['input'] },
  evaluators: [{ kind: 'deterministic', detector: 'pii' }],
  adjudication: { failPolicy: 'closed', review: 'none' },
  actions: [
    { verb: 'enforce', decision: 'deny' },
    { verb: 'record', target: 'check_record' },
  ],
};

const diagnosticRule: Rule = {
  id: 'rule-safety-001',
  enabled: true,
  trigger: 'conversation_settled',
  evaluators: [
    { kind: 'deterministic', detector: 'constraint-violated' },
    { kind: 'decision_model', modelRef: 'calibrated-gate', threshold: 0.5 },
    { kind: 'llm', task: 'review', modelRef: 'reviewer-default' },
  ],
  adjudication: { minConfidence: 0.5, failPolicy: 'closed', review: 'model' },
  actions: [
    { verb: 'record', target: 'telemetry' },
    { verb: 'emit', target: 'findings', options: { category: 'constraint-violated' } },
  ],
};

const memoryRule: Rule = {
  id: 'rule-preference-001',
  enabled: true,
  trigger: 'conversation_settled',
  match: { extensions: { focus: 'preference' } },
  evaluators: [
    { kind: 'decision_model', modelRef: 'calibrated-gate', threshold: 0.6 },
    { kind: 'llm', task: 'extract', outputSchemaRef: 'candidate/v1' },
  ],
  adjudication: { failPolicy: 'skip', review: 'model' },
  actions: [
    { verb: 'record', target: 'telemetry' },
    { verb: 'write', target: 'memory', options: { kind: 'preference', dedupe: true } },
  ],
};

function owners(rule: Rule, registry: readonly RuleCapability[] = capabilities): string[] {
  return compatibleBindings(rule, registry).map((capability) => capability.owner);
}

describe('rule capability resolution', () => {
  it('binds an on-path enforcement rule to exactly the synchronous owner', () => {
    expect(validateRule(guardRule, capabilities).valid).toBe(true);
    expect(owners(guardRule)).toEqual(['guardrails']);
  });

  it('binds a settled-conversation emit rule to the diagnosis owner only', () => {
    expect(validateRule(diagnosticRule, capabilities).valid).toBe(true);
    expect(owners(diagnosticRule)).toEqual(['diagnostics']);
  });

  it('binds a settled-conversation write rule to the memory owner only', () => {
    expect(validateRule(memoryRule, capabilities).valid).toBe(true);
    expect(owners(memoryRule)).toEqual(['memory']);
  });

  it('rejects skip failure policy on a synchronous binding', () => {
    const rule: Rule = {
      ...guardRule,
      adjudication: { ...guardRule.adjudication, failPolicy: 'skip' },
    };
    const validation = validateRule(rule, capabilities);
    expect(validation.valid).toBe(false);
    expect(validation.errors.join(' ')).toContain('synchronous bindings cannot skip');
  });

  it('rejects an enforce action on an asynchronous trigger', () => {
    const rule: Rule = {
      id: 'rule-bad-timing',
      enabled: true,
      trigger: 'backfill',
      evaluators: [],
      adjudication: { failPolicy: 'closed' },
      actions: [{ verb: 'enforce', decision: 'deny' }],
    };
    const validation = validateRule(rule, capabilities);
    expect(validation.valid).toBe(false);
    expect(validation.errors.join(' ')).toContain('no capability binding');
  });

  it('rejects a target the binding does not own', () => {
    const rule: Rule = {
      ...diagnosticRule,
      actions: [{ verb: 'emit', target: 'unregistered-sink' }],
    };
    const validation = validateRule(rule, capabilities);
    expect(validation.valid).toBe(false);
    expect(validation.errors.join(' ')).toContain("target 'unregistered-sink' is not supported");
  });

  it('allows a new owner to be added by registering a capability without changing Rule', () => {
    const evaluationCapability: RuleCapability = {
      bindingId: 'evaluation-scores',
      owner: 'evaluation',
      synchronous: false,
      triggers: ['backfill'],
      actions: [{ verb: 'emit', targets: ['scores'] }],
    };
    const rule: Rule = {
      id: 'rule-score-001',
      enabled: true,
      trigger: 'backfill',
      evaluators: [{ kind: 'llm', task: 'review' }],
      adjudication: { failPolicy: 'skip' },
      actions: [{ verb: 'emit', target: 'scores' }],
    };
    expect(validateRule(rule, [evaluationCapability]).valid).toBe(true);
    expect(owners(rule, [evaluationCapability])).toEqual(['evaluation']);
  });

  it('warns but keeps an unrecognized action routable-as-unknown', () => {
    const rule: Rule = {
      id: 'rule-future',
      enabled: true,
      trigger: 'backfill',
      evaluators: [],
      adjudication: { failPolicy: 'skip' },
      actions: [{ verb: 'future_verb', raw: { value: 1 } }],
    };
    const validation = validateRule(rule, capabilities);
    expect(validation.warnings.join(' ')).toContain("unrecognized action verb 'future_verb'");
    expect(validation.valid).toBe(false);
  });

  it('requires at least one action', () => {
    const rule: Rule = {
      id: 'rule-empty',
      enabled: true,
      trigger: 'backfill',
      evaluators: [],
      adjudication: { failPolicy: 'skip' },
      actions: [],
    };
    expect(validateRule(rule, capabilities).errors).toContain('rule requires at least one action');
  });
});
