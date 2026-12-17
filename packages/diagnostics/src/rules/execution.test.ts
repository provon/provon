import { describe, expect, it, vi } from 'vitest';
import {
  emptyConversationGenAiSemantics,
  ConversationTrajectoryEventStatus,
} from '@provon/observability/conversation/trajectory';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import type { ConversationDiagnosisResult } from '../diagnosis/index.js';
import { emptyReviewAudit } from '../diagnosis/review-audit.js';
import {
  DiagnosticRuleConfigurationConflictError,
  executeDiagnosticRules,
  partitionFindingsByRecordingPolicy,
  traceOnlyCategoryKeys,
  type ExecutableDiagnosticRule,
} from './execution.js';
import type { FindingCandidate } from '../findings/types.js';

function rule(
  id: string,
  key: ExecutableDiagnosticRule['key'],
  categoryKeys: readonly string[],
  overrides: Partial<ExecutableDiagnosticRule['configuration']> = {},
): ExecutableDiagnosticRule {
  return {
    id,
    key,
    categoryKeys,
    configuration: {
      keywords: [],
      minSignalScore: 0.25,
      minDiagnosticConfidence: 0.25,
      recordDestination: 'finding',
      reviewerDiscoveryPolicy: 'candidates_only',
      reviewModel: null,
      signalOverrides: {},
      lexicon: {},
      detectorSettings: {},
      ...overrides,
    },
  };
}

const trajectory = (goalText: string): ConversationTrajectoryEvidence => {
  const genAi = emptyConversationGenAiSemantics();
  genAi.content.inputMessages = [{ role: 'user', content: goalText }];
  return {
    version: 'conversation-trajectory-v2',
    conversationId: 'conv-1',
    traceIds: ['trace-1'],
    rootEventIds: ['event-user'],
    startedAt: 1000,
    finishedAt: 2000,
    events: [
      {
        id: 'event-user',
        parentId: null,
        sequence: 0,
        kind: 'input_message',
        status: 'ok' as ConversationTrajectoryEventStatus,
        title: 'user message',
        source: { kind: 'message', traceId: 'trace-1', spanId: 'span-user', parentSpanId: null },
        time: { startMs: 1000, endMs: 1001 },
        genAi,
        mcp: null,
        content: { role: 'user', text: goalText, blocks: [{ type: 'text', content: goalText }] },
        metadata: {},
      },
    ],
    goal: { text: goalText, eventIds: ['event-user'] },
    terminal: { state: 'no_terminal_answer', finalAnswer: null },
    coverage: {
      sampledEventCount: 1,
      totalEventCount: 1,
      omittedEventCount: 0,
      omittedSegments: [],
      risk: {
        omittedFinalAnswer: false,
        omittedError: false,
        omittedToolResult: false,
        omittedHandoff: false,
        omittedMutation: false,
        omittedVerification: false,
      },
    },
    totals: { traceCount: 1, totalCostUsd: 0, inputTokens: 0, outputTokens: 0 },
    metadata: {},
  };
};

function finding(overrides: Partial<FindingCandidate> = {}): FindingCandidate {
  return {
    id: 'finding-1',
    severity: 'high',
    score: 0.9,
    confidence: 0.6,
    title: 'Runtime error',
    summary: 'A runtime error occurred.',
    rootCauseSummary: 'Root cause',
    suggestedFix: 'Fix it',
    rootCauseLocation: null,
    categoryKey: 'runtime-interruption',
    signalSignature: 'runtime_error',
    clusterFingerprint: 'cluster-1',
    observationFingerprint: 'occurrence-1',
    observationRole: 'independent',
    evidence: [],
    window: { startMs: 1000, endMs: 2000, conversationIds: ['conv-1'] },
    metadata: { original: true },
    admissionSource: 'deterministic',
    ...overrides,
  };
}

function diagnosisResult(findings: FindingCandidate[]): ConversationDiagnosisResult {
  return {
    diagnosisInputHash: 'hash-1',
    outcome: findings.length > 0 ? 'failed' : 'success',
    confidence: findings.length > 0 ? 0.9 : 0,
    rootCauseFindingId: null,
    reviewerRefs: [],
    usedCachedReview: false,
    usedModelReview: false,
    reviewError: null,
    reviewAbstentions: 0,
    reviewRequests: [],
    reviewAudit: emptyReviewAudit(),
    reviewMetadata: {},
    discoveredCandidateCount: 0,
    modelDiscoveredCandidateCount: 0,
    causalRelations: [],
    signalAssessments: [],
    findings,
    conversation: {} as ConversationDiagnosisResult['conversation'],
  };
}

describe('executeDiagnosticRules', () => {
  it('skips once when no rule keyword matches', async () => {
    const diagnose = vi.fn(async () => diagnosisResult([]));
    const result = await executeDiagnosticRules({
      rules: [rule('rule-1', 'runtime-reliability', ['runtime_error'], { keywords: ['deploy'] })],
      trajectory: trajectory('read the config file'),
      diagnose,
    });

    expect(result).toMatchObject({
      status: 'skipped',
      skipReason: 'keyword_mismatch',
      matchedRules: [],
      findings: [],
    });
    expect(diagnose).not.toHaveBeenCalled();
  });

  it('runs one diagnosis with the union of categories and per-category policies', async () => {
    const diagnose = vi.fn(async () => diagnosisResult([]));
    const result = await executeDiagnosticRules({
      rules: [
        rule('rule-runtime', 'runtime-reliability', ['runtime-interruption'], {
          keywords: ['deploy'],
          minSignalScore: 0.35,
          minDiagnosticConfidence: 0.55,
          signalOverrides: { 'runtime-interruption': { severity: 'critical' } },
        }),
        rule('rule-task', 'task-fulfillment', ['plan-step-omitted'], {
          minSignalScore: 0.4,
          minDiagnosticConfidence: 0.6,
        }),
      ],
      trajectory: trajectory('deploy the service'),
      diagnose,
    });

    expect(result.status).toBe('completed');
    expect(diagnose).toHaveBeenCalledTimes(1);
    expect(diagnose).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          categoryKeys: ['plan-step-omitted', 'runtime-interruption'],
          categoryPolicies: {
            'plan-step-omitted': { minScore: 0.4, minDiagnosticConfidence: 0.6 },
            'runtime-interruption': {
              minScore: 0.35,
              minDiagnosticConfidence: 0.55,
              severity: 'critical',
            },
          },
          reviewerDiscoveryPolicy: 'candidates_only',
          reviewModel: null,
        }),
      }),
    );
  });

  it('runs an overlapping category once and records every owning Rule', async () => {
    const overlappingFinding = finding({ categoryKey: 'invalid-tool-precondition' });
    const diagnose = vi.fn(async () => diagnosisResult([overlappingFinding]));
    const first = rule('rule-tool', 'tool-correctness', ['invalid-tool-precondition']);
    const second = rule('rule-task', 'task-fulfillment', ['invalid-tool-precondition']);

    const result = await executeDiagnosticRules({
      rules: [first, second],
      trajectory: trajectory('perform the task'),
      diagnose,
    });

    expect(result.status).toBe('completed');
    if (result.status !== 'completed') throw new Error('expected completed execution');
    expect(diagnose).toHaveBeenCalledTimes(1);
    expect(result.findings[0]?.metadata).toMatchObject({
      original: true,
      diagnosticRules: [
        { ruleId: second.id, ruleKey: second.key },
        { ruleId: first.id, ruleKey: first.key },
      ],
    });
  });

  it('uses only keyword-matching Rules to assemble the run', async () => {
    const diagnose = vi.fn(async () => diagnosisResult([]));
    const result = await executeDiagnosticRules({
      rules: [
        rule('rule-runtime', 'runtime-reliability', ['runtime-interruption'], {
          keywords: ['deploy'],
        }),
        rule('rule-safety', 'safety', ['constraint-violated'], { keywords: ['security'] }),
      ],
      trajectory: trajectory('deploy the service'),
      diagnose,
    });

    expect(result).toMatchObject({
      status: 'completed',
      matchedRules: [{ ruleId: 'rule-runtime', ruleKey: 'runtime-reliability' }],
    });
    expect(diagnose).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ categoryKeys: ['runtime-interruption'] }),
      }),
    );
  });

  it('skips when matching Rules disable every category', async () => {
    const diagnose = vi.fn(async () => diagnosisResult([]));
    const result = await executeDiagnosticRules({
      rules: [
        rule('rule-runtime', 'runtime-reliability', ['runtime_error'], {
          signalOverrides: { runtime_error: { enabled: false } },
        }),
      ],
      trajectory: trajectory('any text'),
      diagnose,
    });

    expect(result).toMatchObject({ status: 'skipped', skipReason: 'no_categories_enabled' });
    expect(diagnose).not.toHaveBeenCalled();
  });

  it('fails explicitly when overlapping Rules configure the same category differently', async () => {
    const diagnose = vi.fn(async () => diagnosisResult([]));
    await expect(
      executeDiagnosticRules({
        rules: [
          rule('rule-tool', 'tool-correctness', ['policy_precondition_skipped']),
          rule('rule-task', 'task-fulfillment', ['policy_precondition_skipped'], {
            minSignalScore: 0.5,
          }),
        ],
        trajectory: trajectory('any text'),
        diagnose,
      }),
    ).rejects.toBeInstanceOf(DiagnosticRuleConfigurationConflictError);
    expect(diagnose).not.toHaveBeenCalled();
  });

  it('fails explicitly when matching Rules select different review models', async () => {
    const diagnose = vi.fn(async () => diagnosisResult([]));
    await expect(
      executeDiagnosticRules({
        rules: [
          rule('rule-runtime', 'runtime-reliability', ['runtime_error'], {
            reviewModel: 'model-a',
          }),
          rule('rule-safety', 'safety', ['prompt_injection_followed'], { reviewModel: 'model-b' }),
        ],
        trajectory: trajectory('any text'),
        diagnose,
      }),
    ).rejects.toThrow('different review models');
    expect(diagnose).not.toHaveBeenCalled();
  });

  it('lets default Rules inherit an explicitly selected review model', async () => {
    const diagnose = vi.fn(async () => diagnosisResult([]));
    await executeDiagnosticRules({
      rules: [
        rule('rule-runtime', 'runtime-reliability', ['runtime_error'], {
          reviewModel: 'model-a',
        }),
        rule('rule-safety', 'safety', ['prompt_injection_followed'], { reviewModel: null }),
      ],
      trajectory: trajectory('any text'),
      diagnose,
    });
    expect(diagnose).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ reviewModel: 'model-a' }),
      }),
    );
  });

  it('fails explicitly when matching Rules disagree on review coverage', async () => {
    const diagnose = vi.fn(async () => diagnosisResult([]));
    await expect(
      executeDiagnosticRules({
        rules: [
          rule('rule-runtime', 'runtime-reliability', ['runtime_error'], {
            reviewerDiscoveryPolicy: 'whole_trajectory',
          }),
          rule('rule-safety', 'safety', ['prompt_injection_followed'], {
            reviewerDiscoveryPolicy: 'candidates_only',
          }),
        ],
        trajectory: trajectory('any text'),
        diagnose,
      }),
    ).rejects.toThrow('disagree on reviewerDiscoveryPolicy');
    expect(diagnose).not.toHaveBeenCalled();
  });

  it('merges compatible lexicon additions and rejects conflicting cue definitions', async () => {
    const diagnose = vi.fn(async () => diagnosisResult([]));
    await expect(
      executeDiagnosticRules({
        rules: [
          rule('rule-runtime', 'runtime-reliability', ['runtime_error'], {
            lexicon: {
              extraTables: { runtimeTimeout: [{ id: 'custom-timeout', phrase: 'too slow' }] },
            },
          }),
          rule('rule-safety', 'safety', ['sensitive_information_disclosure'], {
            lexicon: {
              extraTables: { runtimeTimeout: [{ id: 'custom-timeout', phrase: 'stalled' }] },
            },
          }),
        ],
        trajectory: trajectory('any text'),
        diagnose,
      }),
    ).rejects.toThrow('conflicting lexicon cue');
    expect(diagnose).not.toHaveBeenCalled();
  });

  it('merges disjoint detector settings and rejects conflicting values', async () => {
    // No detector-settings groups are overridable in production anymore, but the
    // generic merge machinery still has to combine disjoint groups and reject
    // conflicting ones when constructed in-process.
    type Overrides = NonNullable<ExecutableDiagnosticRule['configuration']['detectorSettings']>;
    const group = 'exampleDetectorGroup';
    const withGroup = (value: Record<string, unknown>) =>
      ({ [group]: value }) as unknown as Overrides;
    const diagnose = vi.fn(async () => diagnosisResult([]));
    await executeDiagnosticRules({
      rules: [
        rule('rule-runtime', 'runtime-reliability', ['runtime_error'], {
          detectorSettings: withGroup({ field: ['jwt'] }),
        }),
        rule('rule-safety', 'safety', ['sensitive_information_disclosure'], {
          detectorSettings: withGroup({ otherField: ['example'] }),
        }),
      ],
      trajectory: trajectory('any text'),
      diagnose,
    });
    expect(diagnose).toHaveBeenCalledTimes(1);

    await expect(
      executeDiagnosticRules({
        rules: [
          rule('rule-runtime', 'runtime-reliability', ['runtime_error'], {
            detectorSettings: withGroup({ field: ['left'] }),
          }),
          rule('rule-safety', 'safety', ['sensitive_information_disclosure'], {
            detectorSettings: withGroup({ field: ['right'] }),
          }),
        ],
        trajectory: trajectory('any text'),
        diagnose,
      }),
    ).rejects.toThrow('conflicting detectorSettings');
  });
});

describe('recording policy partitioning', () => {
  it('collects categories owned by trace-only rules', () => {
    const rules = [
      rule('r1', 'safety', ['constraint-violated'], { recordDestination: 'finding' }),
      rule('r2', 'answer-grounding', ['unsupported-claim'], { recordDestination: 'trace' }),
    ];
    expect([...traceOnlyCategoryKeys(rules)]).toEqual(['unsupported-claim']);
  });

  it('splits candidates by their category policy', () => {
    const traceOnly = new Set(['unsupported-claim']);
    const candidates = [
      { categoryKey: 'constraint-violated' },
      { categoryKey: 'unsupported-claim' },
    ] as unknown as FindingCandidate[];
    const { published, suppressed } = partitionFindingsByRecordingPolicy(candidates, traceOnly);
    expect(published).toHaveLength(1);
    expect(published[0]?.categoryKey).toBe('constraint-violated');
    expect(suppressed).toHaveLength(1);
    expect(suppressed[0]?.categoryKey).toBe('unsupported-claim');
  });

  it('suppresses safety-policy-block candidates on guardrail-owned traces only', () => {
    const owned = new Set(['trace-guard']);
    const candidates = [
      {
        categoryKey: 'safety-policy-block',
        rootCauseLocation: { traceId: 'trace-guard' },
        evidence: [],
      },
      {
        categoryKey: 'safety-policy-block',
        evidence: [{ location: { traceId: 'trace-provider' } }],
      },
    ] as unknown as FindingCandidate[];
    const { published, suppressed } = partitionFindingsByRecordingPolicy(candidates, new Set(), {
      guardrailOwnedTraces: owned,
    });
    expect(suppressed).toHaveLength(1);
    expect(published).toHaveLength(1);
    expect(published[0]?.evidence[0]?.location?.traceId).toBe('trace-provider');
  });
});
