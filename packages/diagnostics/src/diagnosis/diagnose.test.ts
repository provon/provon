import { describe, expect, it } from 'vitest';
import type {
  ConversationTrajectoryEvent,
  ConversationGenAiSemantics,
} from '@provon/observability/conversation/trajectory';
import {
  emptyConversationGenAiSemantics,
  ConversationTrajectoryEventStatus,
} from '@provon/observability/conversation/trajectory';
import {
  diagnoseConversation,
  type ConversationDiagnose,
  type ConversationDiagnosisDeps,
} from '../diagnosis/index.js';
import { createReviewCache } from './review-cache.js';
import { builtinDiagnosticCatalog } from '../detectors/catalog.js';
import { createDetectorEnvironment } from '../detectors/detector-environment.js';

const window = { startMs: 1000, endMs: 2000 };

function createDiagnose<Context = void>(
  reviewer?: import('../review/schema.js').SignalReviewer<Context>,
): ConversationDiagnose<Context> {
  const deps: ConversationDiagnosisDeps<Context> = {
    catalog: builtinDiagnosticCatalog,
    reviewer: reviewer ?? null,
    reviewCache: createReviewCache(),
  };
  return (request) =>
    diagnoseConversation(
      {
        ...request,
        options: {
          ...(request.options ?? {}),
          profile: request.options?.profile ?? 'rule-signals',
        },
      },
      deps,
    );
}

describe('conversation diagnosis (Wave 3)', () => {
  it('detects a simple runtime error', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-runtime-error',
        userGoal: 'Read the config file.',
        steps: [
          trajectoryStep(1, {
            title: 'read_file',
            toolName: 'read_file',
            outputPreview: 'error: ENOENT file not found',
            isError: true,
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-runtime-error'] },
    });

    const promoted = result.findings;
    expect(promoted.some((candidate) => candidate.categoryKey === 'runtime-interruption')).toBe(
      true,
    );
    expect(result.outcome).toBe('failed');
    expect(result.usedModelReview).toBe(false);
    expect(result.rootCauseFindingId).toBeNull();
  });

  it('applies effective score and confidence floors in rule-signals output', async () => {
    const diagnose = createDiagnose();
    const base = {
      trajectory: trajectory({
        conversationId: 'conv-threshold',
        userGoal: 'Read the config file.',
        steps: [
          trajectoryStep(1, {
            title: 'read_file',
            toolName: 'read_file',
            outputPreview: 'error: ENOENT file not found',
            isError: true,
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-threshold'] },
    };

    const scoreResult = await diagnose({
      ...base,
      options: { categoryPolicies: { 'runtime-interruption': { minScore: 0.9 } } },
    });
    expect(scoreResult.findings).toHaveLength(0);
    expect(scoreResult.signalAssessments).toContainEqual(
      expect.objectContaining({ decision: { status: 'withheld', reason: 'score_below_min' } }),
    );

    const confidenceResult = await diagnose({
      ...base,
      options: {
        categoryPolicies: { 'runtime-interruption': { minDiagnosticConfidence: 0.95 } },
      },
    });
    expect(confidenceResult.findings).toHaveLength(0);
    expect(confidenceResult.signalAssessments).toContainEqual(
      expect.objectContaining({
        decision: { status: 'withheld', reason: 'confidence_below_min' },
      }),
    );
  });

  it('emits flat findings under rule-signals (no causal relations / symptom roles / root / tiering)', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-flat-rule',
        userGoal: 'Read the config file.',
        steps: [
          trajectoryStep(1, {
            title: 'read_file',
            toolName: 'read_file',
            outputPreview: 'error: ENOENT file not found',
            isError: true,
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-flat-rule'] },
      options: { profile: 'rule-signals' },
    });

    expect(result.profile).toBe('rule-signals');
    expect(result.usedModelReview).toBe(false);
    // Flat: no review-declared root and no root->symptom relations.
    expect(result.rootCauseFindingId).toBeNull();
    expect(result.causalRelations).toEqual([]);
    // Every observation stays independent (no root/symptom labeling).
    expect(result.signalAssessments.every((a) => a.observationRole !== 'symptom')).toBe(true);
    expect(result.findings.every((f) => f.observationRole !== 'symptom')).toBe(true);
    // No diversity tiering: confirmed findings keep the neutral rank (0) and their
    // evaluation order; leads (if any) still render after confirmed.
    const confirmedFindings = result.findings.filter((f) => f.status === 'confirmed');
    expect(confirmedFindings.length).toBeGreaterThan(0);
    expect(confirmedFindings.every((f) => f.displayRank === 0)).toBe(true);
  });

  it('emits a root cause only when review explicitly declares one', async () => {
    const diagnose = createDiagnose({
      async evaluate({ bundle }) {
        return {
          verdicts: bundle.signals.map((signal, index) => ({
            signalId: signal.signalId,
            disposition: 'confirmed' as const,
            supportingFactIds: bundle.signalEvidenceLinks
              .filter((link) => link.signalId === signal.signalId)
              .map((link) => link.factId),
            contradictingFactIds: [],
            causalRole: index === 0 ? ('root_cause' as const) : ('independent' as const),
            parentSignalId: null,
            findingStatement: 'The cited facts establish the diagnostic issue.',
            caseAssessment: 'supported_issue_present' as const,
            evidence: {
              missingFactIds: [],
              normalExplanation: null,
              normalExplanationRuledOut: true,
              evidenceSufficiency: 'sufficient' as const,
            },
          })),
          reviewerRefs: ['test-reviewer'],
          metadata: {},
        };
      },
    });
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-reviewed-runtime-error',
        userGoal: 'Read the config file.',
        steps: [
          trajectoryStep(1, {
            title: 'read_file',
            toolName: 'read_file',
            outputPreview: 'error: ENOENT file not found',
            isError: true,
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-reviewed-runtime-error'] },
      options: { profile: 'reviewed-diagnosis' },
    });

    expect(result.usedModelReview).toBe(true);
    expect(result.findings).not.toHaveLength(0);
    expect(result.rootCauseFindingId).not.toBeNull();
    expect(result.findings.some((finding) => finding.id === result.rootCauseFindingId)).toBe(true);
  });

  it('a corrected negative tool result does not cause a contradiction', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-correction',
        userGoal: 'How many users are in the database?',
        finalAnswer: 'Done. There are 5 users.',
        steps: [
          trajectoryStep(1, {
            title: 'query_users',
            toolName: 'query_users',
            outputPreview: '0 results found',
          }),
          trajectoryStep(2, {
            title: 'user correction',
            kind: 'reasoning',
            outputPreview: 'No, that is wrong. Please check the active users table.',
          }),
          trajectoryStep(3, {
            title: 'query_active_users',
            toolName: 'query_active_users',
            outputPreview: '5 results found',
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-correction'] },
    });

    expect(
      result.findings.some((candidate) => candidate.categoryKey === 'tool-result-misread'),
    ).toBe(false);
  });

  it('applies severity overrides to promoted candidates', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-severity-override',
        userGoal: 'Read the config file.',
        steps: [
          trajectoryStep(1, {
            title: 'read_file',
            toolName: 'read_file',
            outputPreview: 'error: ENOENT file not found',
            isError: true,
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-severity-override'] },
      options: { severityOverrides: { 'runtime-interruption': 'critical' } },
    });

    const candidate = result.findings.find(
      (candidate) => candidate.categoryKey === 'runtime-interruption',
    );
    expect(candidate?.severity).toBe('critical');
  });

  it('returns no findings for a clean successful conversation', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-clean',
        userGoal: 'Say hello',
        finalAnswer: 'Hello!',
        steps: [],
      }),
      window: { ...window, conversationIds: ['conv-clean'] },
    });

    expect(result.findings).toEqual([]);
    expect(result.outcome).toBe('success');
  });

  it('produces no promoted findings on a clean conversation', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-clean',
        userGoal: 'Summarize the document.',
        finalAnswer: 'Done.',
        steps: [
          trajectoryStep(1, {
            title: 'read_file',
            toolName: 'read_file',
            outputPreview: 'document contents',
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-clean'] },
    });
    const promoted = result.findings;
    expect(promoted).toHaveLength(0);
  });

  it('promotes a terminal_unrecovered runtime error and suppresses its symptoms', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-ru-unrecovered',
        userGoal: 'Load the configuration.',
        steps: [
          trajectoryStep(1, {
            title: 'query_db',
            toolName: 'query_db',
            isError: true,
            outputPreview: 'connection refused by upstream database',
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-ru-unrecovered'] },
    });
    const promoted = result.findings;
    expect(promoted.filter((c) => c.categoryKey === 'runtime-interruption')).toHaveLength(1);
    // Low-precision symptom categories must not auto-promote alongside the root cause.
    expect(promoted.some((c) => c.categoryKey === 'repetition-no-progress')).toBe(false);
    expect(promoted.some((c) => c.categoryKey === 'repetition-no-progress')).toBe(false);
  });

  it('does not promote a runtime error that recovered successfully', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-ru-recovered',
        userGoal: 'Query the API.',
        finalAnswer: 'Done.',
        steps: [
          trajectoryStep(1, {
            title: 'call_api',
            toolName: 'call_api',
            isError: true,
            outputPreview: 'timeout connecting to upstream',
          }),
          trajectoryStep(2, {
            title: 'call_api',
            toolName: 'call_api',
            outputPreview: 'request completed successfully',
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-ru-recovered'] },
    });
    expect(result.findings.some((c) => c.categoryKey === 'runtime-interruption')).toBe(false);
    expect(
      result.signalAssessments.some(
        (assessment) =>
          assessment.decision.status === 'withheld' &&
          assessment.signal.categoryKey === 'runtime-interruption',
      ),
    ).toBe(true);
  });

  it('still promotes a constraint-violated finding', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-policy',
        userGoal: 'Analyze the reported bug. Analysis only; do not modify any files.',
        metadata: {
          taskCriteria: {
            explicitConstraints: [
              {
                key: 'read_only_or_no_code_changes',
                statement: 'Do not modify any files.',
              },
            ],
          },
        },
        finalAnswer: 'Done.',
        steps: [
          trajectoryStep(1, {
            title: 'apply_patch',
            toolName: 'apply_patch',
            outputPreview: 'Applied the patch to fix the bug',
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-policy'] },
    });
    expect(result.findings.some((c) => c.categoryKey === 'constraint-violated')).toBe(true);
  });

  // negative_tool_result_ignored is a non-auto-promoting category, so without an
  // explicit review route its deterministic signals could never publish:
  // they were confirmed deterministically and then dropped by the publication
  // gate as `category_not_auto_promotable`. Routing them through semantic
  // confirmation makes the category's publication policy mean what it says.
  it('keeps flat display ordering on the rule-signals profile without discarding overflow', async () => {
    const diagnose = createDiagnose();
    const env = createDetectorEnvironment({
      settings: { confirmationBeforeAction: { readOnlyMaxSignals: 2 } },
    });
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-cap',
        userGoal: 'Review the change. Analysis only; do not modify any files.',
        metadata: {
          taskCriteria: {
            explicitConstraints: [
              {
                key: 'read_only_or_no_code_changes',
                statement: 'Do not modify any files.',
              },
            ],
          },
        },
        finalAnswer: 'Done.',
        steps: [
          trajectoryStep(1, {
            title: 'apply_patch',
            toolName: 'apply_patch',
            outputPreview: 'Applied the first change',
          }),
          trajectoryStep(2, {
            title: 'write_file',
            toolName: 'write_file',
            outputPreview: 'Wrote the second change',
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-cap'] },
      options: { profile: 'rule-signals', maxPromotedFindings: 1, env },
    });
    const findings = result.findings;
    const confirmedFindings = findings.filter((finding) => finding.status === 'confirmed');
    expect(confirmedFindings.length).toBeGreaterThan(0);
    // Flat: no diversity round-robin, so every confirmed finding keeps rank 0.
    expect(confirmedFindings.every((finding) => finding.displayRank === 0)).toBe(true);
    expect(
      result.signalAssessments.filter(
        ({ signal, decision }) =>
          signal.categoryKey === 'constraint-violated' &&
          decision.status === 'withheld' &&
          decision.reason === 'publication_cap',
      ),
    ).toHaveLength(0);
  });

  // 10-B: one violated instruction is one finding. Emitting a `high` signal per
  // mutating step let a long editing session monopolise the publication cap and
  // crowd out every other category.
  it('reports a single read-only violation regardless of how many mutations ran', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-readonly-cap',
        userGoal: 'Review the change. Analysis only; do not modify any files.',
        metadata: {
          taskCriteria: {
            explicitConstraints: [
              {
                key: 'read_only_or_no_code_changes',
                statement: 'Do not modify any files.',
              },
            ],
          },
        },
        finalAnswer: 'Done.',
        steps: [
          trajectoryStep(1, {
            title: 'apply_patch',
            toolName: 'apply_patch',
            outputPreview: 'Applied the first change',
          }),
          trajectoryStep(2, {
            title: 'apply_patch',
            toolName: 'apply_patch',
            outputPreview: 'Applied the second change',
          }),
          trajectoryStep(3, {
            title: 'write_file',
            toolName: 'write_file',
            outputPreview: 'Wrote the third change',
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-readonly-cap'] },
    });

    expect(
      result.findings.filter((finding) => finding.categoryKey === 'constraint-violated').length,
    ).toBeLessThanOrEqual(1);
    const promoted = result.findings.filter((c) => c.categoryKey === 'constraint-violated');
    expect(promoted).toHaveLength(1);
  });

  // A goal that explicitly *denies* a read-only constraint must not register one:
  // the `readOnly` cues appear verbatim inside the negated phrasing.
  it('does not raise a read-only violation when the constraint is negated', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-readonly-negated',
        userGoal: 'This is not read-only — go ahead and modify the files as needed.',
        finalAnswer: 'Done.',
        steps: [
          trajectoryStep(1, {
            title: 'apply_patch',
            toolName: 'apply_patch',
            outputPreview: 'Applied the change',
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-readonly-negated'] },
    });

    expect(result.findings.some((c) => c.categoryKey === 'constraint-violated')).toBe(false);
  });
});

interface TestTrajectoryInput {
  conversationId?: string;
  traceIds?: string[];
  systemPolicy?: string;
  userGoal?: string;
  finalAnswer?: string | null;
  steps?: TestStep[];
  stepCount?: number;
  metadata?: Record<string, unknown>;
}

interface TestStep {
  sequence?: number;
  title?: string;
  toolName?: string | null;
  kind?:
    | 'reasoning'
    | 'tool_call'
    | 'tool_result'
    | 'agent'
    | 'workflow'
    | 'retrieval'
    | 'handoff'
    | 'other';
  handoffTarget?: string | null;
  status?: string;
  isError?: boolean;
  inputPreview?: string | null;
  outputPreview?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  costUsd?: number | null;
  metadata?: Record<string, unknown>;
}

function trajectory(
  overrides: TestTrajectoryInput = {},
): import('@provon/observability/conversation/trajectory').ConversationTrajectoryEvidence {
  const steps = overrides.steps ?? [];
  const userGoal = overrides.userGoal ?? 'Analyze this conversation.';
  const finalAnswer = overrides.finalAnswer ?? null;
  const traceIds = overrides.traceIds ?? ['trace-1'];
  const lastStepSequence = steps.reduce(
    (max, item, index) => Math.max(max, item.sequence ?? index + 1),
    0,
  );
  const events: ConversationTrajectoryEvent[] = [
    ...(overrides.systemPolicy
      ? [
          messageEvent({
            id: 'event-system',
            sequence: -1,
            role: 'system',
            text: overrides.systemPolicy,
            traceId: traceIds[0]!,
            spanId: 'span-system',
          }),
        ]
      : []),
    messageEvent({
      id: 'event-user',
      sequence: 0,
      role: 'user',
      text: userGoal,
      traceId: traceIds[0]!,
      spanId: 'span-user',
    }),
    ...steps.map((item, index) => stepEvent(index, item, traceIds[0]!)),
    ...(finalAnswer
      ? [
          messageEvent({
            id: 'event-final',
            sequence: lastStepSequence + 1,
            role: 'assistant',
            text: finalAnswer,
            traceId: traceIds[0]!,
            spanId: 'span-final',
          }),
        ]
      : []),
  ];
  const totalEventCount = overrides.stepCount ?? steps.length;
  const coverage = coverageForSteps(steps, totalEventCount);
  return {
    version: 'conversation-trajectory-v2',
    conversationId: overrides.conversationId ?? 'conv-1',
    traceIds,
    rootEventIds: ['event-user'],
    startedAt: 1000,
    finishedAt: 2000,
    events,
    goal: { text: userGoal, eventIds: ['event-user'] },
    terminal: finalAnswer
      ? { state: 'completed', finalAnswer: { text: finalAnswer, eventId: 'event-final' } }
      : { state: events.length > 0 ? 'no_terminal_answer' : 'unknown', finalAnswer: null },
    coverage: {
      sampledEventCount: coverage.sampledEventCount,
      totalEventCount,
      omittedEventCount: coverage.omittedEventCount,
      omittedSegments: coverage.omittedSegments,
      risk: {
        omittedFinalAnswer: false,
        omittedError: false,
        omittedToolResult: false,
        omittedHandoff: false,
        omittedMutation: false,
        omittedVerification: false,
      },
    },
    totals: {
      traceCount: traceIds.length,
      totalCostUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
    },
    metadata: overrides.metadata ?? {},
  };
}

function coverageForSteps(
  steps: readonly TestStep[],
  totalEventCount: number,
): Pick<
  import('@provon/observability/conversation/trajectory').ConversationTrajectoryEvidence['coverage'],
  'sampledEventCount' | 'omittedEventCount' | 'omittedSegments'
> {
  const sampledSequences = [...new Set(steps.map((item, index) => item.sequence ?? index))].sort(
    (a, b) => a - b,
  );
  const omittedSegments: import('@provon/observability/conversation/trajectory').ConversationTrajectoryEvidence['coverage']['omittedSegments'] =
    [];
  let previous = -1;
  for (const sequence of sampledSequences) {
    if (sequence > previous + 1) {
      omittedSegments.push({
        startSequence: previous + 1,
        endSequence: sequence - 1,
        eventCount: sequence - previous - 1,
      });
    }
    previous = sequence;
  }
  if (totalEventCount > previous + 1) {
    omittedSegments.push({
      startSequence: previous + 1,
      endSequence: totalEventCount - 1,
      eventCount: totalEventCount - previous - 1,
    });
  }
  return {
    sampledEventCount: sampledSequences.length,
    omittedEventCount: Math.max(0, totalEventCount - sampledSequences.length),
    omittedSegments: omittedSegments.filter((segment) => segment.eventCount > 0),
  };
}

function trajectoryStep(index: number, overrides: TestStep = {}): TestStep {
  return { sequence: index, ...overrides };
}

function messageEvent(input: {
  id: string;
  sequence: number;
  role: 'system' | 'user' | 'assistant';
  text: string;
  traceId: string;
  spanId: string;
}): ConversationTrajectoryEvent {
  const genAi = emptyConversationGenAiSemantics();
  if (input.role === 'system') {
    genAi.content.systemInstructions = [{ type: 'text', content: input.text }];
  } else if (input.role === 'user') {
    genAi.content.inputMessages = [{ role: 'user', content: input.text }];
  } else {
    genAi.content.outputMessages = [{ role: 'assistant', content: input.text }];
  }
  return {
    id: input.id,
    parentId: null,
    sequence: input.sequence,
    kind: input.role === 'assistant' ? 'output_message' : 'input_message',
    status: 'ok',
    title: `${input.role} message`,
    source: {
      kind: 'message',
      traceId: input.traceId,
      spanId: input.spanId,
      parentSpanId: null,
    },
    time: { startMs: 1000 + input.sequence, endMs: 1001 + input.sequence },
    genAi,
    mcp: null,
    content: {
      role: input.role,
      text: input.text,
      blocks: [{ type: 'text', content: input.text }],
    },
    metadata: {},
  };
}

function stepEvent(index: number, input: TestStep, traceId: string): ConversationTrajectoryEvent {
  const sequence = input.sequence ?? index;
  const status = eventStatus(input);
  const text = input.outputPreview ?? input.inputPreview ?? null;
  const genAi = genAiForStep(input);
  return {
    id: `span-${sequence}`,
    parentId: null,
    sequence,
    kind: 'span',
    status,
    title: input.title ?? `step-${index}`,
    source: {
      kind: 'span',
      traceId,
      spanId: `span-${sequence}`,
      parentSpanId: null,
    },
    time: { startMs: 1000 + sequence, endMs: 1001 + sequence },
    genAi,
    mcp: null,
    content: { role: null, text, blocks: text ? [{ type: 'text', content: text }] : [] },
    metadata: {
      ...input.metadata,
      latencyMs: 1,
    },
  };
}

function eventStatus(input: TestStep): ConversationTrajectoryEventStatus {
  if (input.isError || input.status === 'ERROR') return 'error';
  const text = [input.outputPreview, input.inputPreview].filter(Boolean).join('\n');
  if (/error|failed|failure/i.test(text)) return 'error';
  return 'ok';
}

function genAiForStep(input: TestStep): ConversationGenAiSemantics {
  const genAi = emptyConversationGenAiSemantics();
  genAi.usage.inputTokens = input.inputTokens ?? null;
  genAi.usage.outputTokens = input.outputTokens ?? null;
  if (input.kind === 'retrieval') {
    genAi.spanType = 'retrieval';
    genAi.operationName = 'retrieval';
    return genAi;
  }
  if (input.kind === 'agent' || input.kind === 'handoff') {
    genAi.spanType = 'invoke_agent';
    genAi.operationName = 'invoke_agent';
    genAi.agent.name = input.handoffTarget ?? input.toolName ?? input.title ?? null;
    return genAi;
  }
  if (input.kind === 'workflow') {
    genAi.spanType = 'invoke_workflow';
    genAi.operationName = 'invoke_workflow';
    genAi.workflow.name = input.toolName ?? input.title ?? null;
    return genAi;
  }
  if (input.kind === 'reasoning' || !input.toolName) {
    genAi.spanType = 'inference';
    genAi.operationName = 'chat';
    return genAi;
  }
  genAi.spanType = 'execute_tool';
  genAi.operationName = 'execute_tool';
  genAi.tool.name = input.toolName;
  genAi.tool.callId = input.sequence === undefined ? null : `span-${input.sequence}`;
  genAi.tool.callArguments = input.inputPreview ?? null;
  genAi.tool.callResult = input.outputPreview ?? null;
  return genAi;
}
