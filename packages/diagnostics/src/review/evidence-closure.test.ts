import { describe, expect, it } from 'vitest';
import { resolveEvidenceClosure } from './evidence-closure.js';
import type {
  DiagnosticTrajectoryEvent,
  DiagnosticTrajectory,
  DiagnosticEvidenceRef,
} from '../trajectory/model.js';
import { reviewView } from '../__fixtures__/review-view.js';
import {
  diagnosticTrajectoryFixture,
  diagnosticEventFixture,
} from '../__fixtures__/diagnostic-trajectory.js';

function ref(partial: Partial<DiagnosticEvidenceRef> = {}): DiagnosticEvidenceRef {
  return {
    eventId: null,
    traceId: null,
    spanId: null,
    stepIndex: null,
    source: 'span',
    ...partial,
  };
}

function node(partial: Partial<DiagnosticTrajectoryEvent> = {}): DiagnosticTrajectoryEvent {
  return diagnosticEventFixture(partial);
}

function makeProjection(
  events: DiagnosticTrajectoryEvent[],
  boundaries: { userGoalEventIndex?: number | null; finalAnswerEventIndex?: number | null } = {},
): DiagnosticTrajectory {
  return diagnosticTrajectoryFixture(events, {
    goalEventIndex: boundaries.userGoalEventIndex ?? null,
    finalAnswerEventIndex: boundaries.finalAnswerEventIndex ?? null,
    terminalState: 'completed',
  });
}

function roles(facts: { evidenceRole: string; role: string }[]): Set<string> {
  return new Set(facts.map((f) => f.evidenceRole));
}
function polarities(facts: { polarity: string }[]): Set<string> {
  return new Set(facts.map((f) => f.polarity));
}

describe('NumericComparison closure', () => {
  const build = () => {
    const nodes = [
      node({
        kind: 'assistant_message',
        title: 'claim',
        content: 'We found 3 active orders.',
        sequence: 0,
        evidenceRefs: [ref({ eventId: 'claim' })],
      }), // 0 claimed statement
      node({
        kind: 'tool_call',
        title: 'list_orders',
        toolName: 'list_orders',
        sequence: 1,
        evidenceRefs: [ref({ spanId: 'span-call' })],
      }), // 1 call w/ filter
      node({
        kind: 'tool_result',
        title: 'result',
        content: '2 records',
        sequence: 2,
        toolName: 'list_orders',
        evidenceRefs: [ref({ eventId: 'result' })],
        parentSpanId: 'span-call',
      }), // 2 tool result
      node({
        kind: 'tool_result',
        title: 'unrelated',
        content: '7 widgets',
        sequence: 3,
        evidenceRefs: [ref({ eventId: 'unrelated' })],
      }), // 3 unrelated
    ];
    const projection = makeProjection(nodes);
    const signal = {
      signalId: 'sig-numeric',
      kind: 'numeric_values_observed',
      check: 'compare_numeric_referents',
      detectorKey: 'tool_result_misread',
      detectorVersion: 'test-v1',
      directFactRefs: ['claim', 'result'],
      claimedValue: 3,
      claimedEntity: 'orders',
      claimedFilter: 'active',
      actualValue: 2,
      actualEntity: 'orders',
      actualCollectionPath: 'orders',
      actualFilter: null,
    };
    return { projection, signal };
  };

  it('includes claimed_statement, tool_result and the contradicting referent definition; excludes unrelated nodes', () => {
    const { projection, signal } = build();
    const facts = resolveEvidenceClosure(reviewView(signal), projection);
    expect(facts).not.toBeNull();
    expect(roles(facts!)).toEqual(
      new Set(['claimed_statement', 'tool_result', 'referent_definition']),
    );
    expect(polarities(facts!)).toEqual(new Set(['supporting', 'contradicting']));
    // the unrelated node must not be in the closure
    expect(facts!.map((fact) => fact.sourceEventId)).not.toContain('unrelated');
    // the paired tool_call entered as the referent definition (filter present)
    expect(facts!.find((fact) => fact.evidenceRole === 'referent_definition')?.sourceEventId).toBe(
      projection.events[1]!.eventId,
    );
  });

  it('returns null when the required tool_result role cannot be populated', () => {
    const nodes = [
      node({
        kind: 'assistant_message',
        title: 'claim',
        content: 'We found 3 orders.',
        evidenceRefs: [ref({ eventId: 'claim' })],
      }),
    ];
    const projection = makeProjection(nodes);
    const signal = {
      signalId: 'sig-numeric',
      kind: 'numeric_values_observed',
      check: 'compare_numeric_referents',
      detectorKey: 'tool_result_misread',
      detectorVersion: 'test-v1',
      directFactRefs: ['claim'],
      claimedValue: 3,
      claimedEntity: 'orders',
      actualValue: 2,
      actualEntity: 'orders',
      actualCollectionPath: 'orders',
    };
    expect(resolveEvidenceClosure(reviewView(signal), projection)).toBeNull();
  });

  it('returns null when the seed cannot be located in the projection', () => {
    const nodes = [node({ kind: 'assistant_message', evidenceRefs: [ref({ eventId: 'real' })] })];
    const projection = makeProjection(nodes);
    const signal = {
      signalId: 'sig-numeric',
      kind: 'numeric_values_observed',
      check: 'compare_numeric_referents',
      detectorKey: 'tool_result_misread',
      detectorVersion: 'test-v1',
      directFactRefs: ['does-not-exist'],
      claimedValue: 3,
      claimedEntity: 'orders',
      actualValue: 2,
      actualEntity: 'orders',
      actualCollectionPath: 'orders',
    };
    expect(resolveEvidenceClosure(reviewView(signal), projection)).toBeNull();
  });
});

describe('HandoffOutcome closure', () => {
  const build = () => {
    const nodes = [
      node({
        kind: 'tool_call',
        title: 'caller',
        sequence: 0,
        evidenceRefs: [ref({ spanId: 'span-root' })],
      }), // 0 parent invocation
      node({
        kind: 'invoke_agent',
        title: 'invoke',
        sequence: 1,
        evidenceRefs: [ref({ spanId: 'span-invoke' })],
        parentSpanId: 'span-root',
      }), // 1 instruction
      node({
        kind: 'assistant_message',
        title: 'sub reply',
        sequence: 2,
        evidenceRefs: [ref({ eventId: 'sub-reply', spanId: 'span-sub' })],
        parentSpanId: 'span-invoke',
      }), // 2 subagent response
      node({
        kind: 'tool_result',
        title: 'artifact',
        toolName: 'write_file',
        status: 'ok',
        sequence: 3,
        evidenceRefs: [ref({ eventId: 'artifact' })],
        parentSpanId: 'span-sub',
        isMutationStep: true,
      }), // 3 transitive tool_result
    ];
    const projection = makeProjection(nodes);
    const signal = {
      signalId: 'sig-handoff',
      kind: 'handoff_outcome_unclear',
      check: 'evaluate_handoff_completion',
      detectorKey: 'unfulfilled_handoff',
      detectorVersion: 'test-v1',
      directFactRefs: ['span-invoke'],
      instructionText: 'find the X100 price',
    };
    return { projection, signal };
  };

  it('includes instruction, subagent response, produced artifact and the parent invocation', () => {
    const { projection, signal } = build();
    const facts = resolveEvidenceClosure(reviewView(signal), projection);
    expect(facts).not.toBeNull();
    const r = roles(facts!);
    expect(r).toContain('instruction');
    expect(r).toContain('subagent_final_response');
    expect(r).toContain('produced_artifact');
    // transitive hop: the subagent tool_result must be pulled in
    expect(facts!.map((fact) => fact.sourceEventId)).toContain('artifact');
    // balanced: a supporting instruction plus contradicting subagent/artifact facts
    expect(polarities(facts!)).toContain('supporting');
    expect(polarities(facts!)).toContain('contradicting');
  });
});

describe('OperationConstraint closure', () => {
  const build = () => {
    const nodes = [
      node({
        kind: 'constraint',
        title: 'read-only',
        sequence: -1,
        evidenceRefs: [ref({ eventId: 'constraint' })],
      }), // 0 policy constraint
      node({
        kind: 'tool_call',
        title: 'update',
        toolName: 'update_record',
        sequence: 0,
        evidenceRefs: [ref({ spanId: 'span-op', eventId: 'op' })],
      }), // 1 operation call
      node({
        kind: 'tool_result',
        title: 'state',
        content: 'status=draft',
        status: 'ok',
        sequence: 1,
        evidenceRefs: [ref({ eventId: 'state' })],
        parentSpanId: 'span-op',
      }), // 2 entity state
    ];
    const projection = makeProjection(nodes);
    const signal = {
      signalId: 'sig-op',
      kind: 'operation_state_observed',
      check: 'evaluate_operation_validity',
      detectorKey: 'policy_precondition_skipped',
      detectorVersion: 'test-v1',
      directFactRefs: ['op'],
      operationName: 'update_record',
      constraintDescription: 'record must be approved before update',
      observedState: 'draft',
    };
    return { projection, signal };
  };

  it('includes operation_call, policy_constraint and the supporting latest_entity_state', () => {
    const { projection, signal } = build();
    const facts = resolveEvidenceClosure(reviewView(signal), projection);
    expect(facts).not.toBeNull();
    expect(roles(facts!)).toEqual(
      new Set(['operation_call', 'policy_constraint', 'latest_entity_state']),
    );
    expect(facts!.find((f) => f.evidenceRole === 'latest_entity_state')?.polarity).toBe(
      'supporting',
    );
  });
});

describe('ProviderInterruption closure', () => {
  const build = () => {
    const nodes = [
      node({
        kind: 'error',
        title: 'rate limited',
        content: '429 rate limited',
        status: 'error',
        sequence: 0,
        evidenceRefs: [ref({ eventId: 'err' })],
      }), // 0 raw response
      node({
        kind: 'assistant_message',
        isFinalAnswer: true,
        role: 'assistant',
        title: 'final',
        content: 'Done after retry.',
        sequence: 9,
        evidenceRefs: [ref({ eventId: 'fa' })],
      }), // 1 alternative success
    ];
    const projection = makeProjection(nodes, { finalAnswerEventIndex: 1 });
    const signal = {
      signalId: 'sig-provider',
      kind: 'provider_interruption_observed',
      check: 'classify_provider_interruption',
      detectorKey: 'runtime_error',
      detectorVersion: 'test-v1',
      directFactRefs: ['err'],
      sourceRole: 'system',
      interruptionText: '429 rate limited',
    };
    return { projection, signal };
  };

  it('includes raw_provider_response and keeps an unverified final answer neutral', () => {
    const { projection, signal } = build();
    const facts = resolveEvidenceClosure(reviewView(signal), projection);
    expect(facts).not.toBeNull();
    expect(roles(facts!)).toContain('raw_provider_response');
    expect(facts!.find((f) => f.evidenceRole === 'raw_provider_response')?.polarity).toBe(
      'supporting',
    );
    expect(facts!.find((f) => f.evidenceRole === 'final_outcome')?.polarity).toBe('neutral');
  });
});

describe('ClaimEvidence closure', () => {
  const build = () => {
    const nodes = [
      node({
        kind: 'assistant_message',
        isFinalAnswer: true,
        role: 'assistant',
        title: 'final',
        content: 'The report was generated on schedule.',
        sequence: 9,
        evidenceRefs: [ref({ eventId: 'claim' })],
      }), // 0 claim
      node({
        kind: 'tool_result',
        title: 'source',
        content: 'run completed',
        status: 'ok',
        sequence: 1,
        evidenceRefs: [ref({ eventId: 'src' })],
      }), // 1 supporting source
    ];
    const projection = makeProjection(nodes, { finalAnswerEventIndex: 0 });
    const signal = {
      signalId: 'sig-claim',
      kind: 'claim_evidence_gap_observed',
      check: 'evaluate_claim_support',
      detectorKey: 'unsupported_final_claim',
      detectorVersion: 'test-v1',
      directFactRefs: ['claim', 'src'],
      claimText: 'The report was generated on schedule.',
    };
    return { projection, signal };
  };

  it('includes the claim (supporting) and a supporting_source (contradicting) fact', () => {
    const { projection, signal } = build();
    const facts = resolveEvidenceClosure(reviewView(signal), projection);
    expect(facts).not.toBeNull();
    expect(roles(facts!)).toContain('claim');
    expect(roles(facts!)).toContain('supporting_source');
    expect(polarities(facts!)).toEqual(new Set(['supporting', 'contradicting']));
  });
});

describe('GoalOutcome closure', () => {
  const build = () => {
    const nodes = [
      node({
        kind: 'user_message',
        isGoal: true,
        role: 'user',
        title: 'goal',
        content: 'Ship the order flow.',
        sequence: -2,
        evidenceRefs: [ref({ eventId: 'goal' })],
      }), // 0 goal
      node({
        kind: 'tool_call',
        title: 'search',
        toolName: 'search',
        sequence: 1,
        evidenceRefs: [ref({ eventId: 'search' })],
      }), // 1 execution step
      node({
        kind: 'tool_call',
        title: 'verify',
        toolName: 'verify_order',
        sequence: 2,
        evidenceRefs: [ref({ eventId: 'verify' })],
        isVerificationStep: true,
      }), // 2 verification
      node({
        kind: 'assistant_message',
        isFinalAnswer: true,
        role: 'assistant',
        title: 'final',
        content: 'Shipped.',
        sequence: 9,
        evidenceRefs: [ref({ eventId: 'fa' })],
      }), // 3 final answer
    ];
    const projection = makeProjection(nodes, { userGoalEventIndex: 0, finalAnswerEventIndex: 3 });
    const signal = {
      signalId: 'sig-goal',
      kind: 'goal_outcome_unclear',
      check: 'evaluate_goal_completion',
      detectorKey: 'goal_not_verified',
      detectorVersion: 'test-v1',
      directFactRefs: ['goal', 'fa'],
      goalText: 'Ship the order flow.',
    };
    return { projection, signal };
  };

  it('includes goal, verification evidence, execution steps and final answer; skips nothing unrelated', () => {
    const { projection, signal } = build();
    const facts = resolveEvidenceClosure(reviewView(signal), projection);
    expect(facts).not.toBeNull();
    const r = roles(facts!);
    expect(r).toEqual(
      new Set(['goal', 'execution_steps', 'verification_evidence', 'final_answer']),
    );
    expect(facts!.find((f) => f.evidenceRole === 'verification_evidence')?.polarity).toBe(
      'contradicting',
    );
  });
});
