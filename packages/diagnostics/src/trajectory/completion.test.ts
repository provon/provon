import { describe, expect, it } from 'vitest';
import type {
  ConversationTrajectoryEvent,
  ConversationTrajectoryEvidence,
} from '@provon/observability/conversation/trajectory';
import { emptyConversationGenAiSemantics } from '@provon/observability/conversation/trajectory';
import { buildDetectorInput, trajectory, step } from '../detectors/__fixtures__/trajectory.js';
import { assessCompletionState, type CompletionAssessment } from './completion.js';

function assessmentFor(overrides: Parameters<typeof trajectory>[0] = {}): CompletionAssessment {
  return assessCompletionState(buildDetectorInput(trajectory(overrides)));
}

/** A runtime-originated log/event boundary (e.g. a process stderr / cutoff). */
function runtimeBoundaryEvent(
  sequence: number,
  title: string,
  text: string,
): ConversationTrajectoryEvent {
  const genAi = emptyConversationGenAiSemantics();
  return {
    id: `runtime-${sequence}`,
    parentId: null,
    sequence,
    kind: 'event',
    status: 'error',
    title,
    source: {
      kind: 'log',
      traceId: 'trace-1',
      spanId: `span-runtime-${sequence}`,
      parentSpanId: null,
    },
    time: { startMs: 1000 + sequence, endMs: 1001 + sequence },
    genAi,
    mcp: null,
    content: { role: null, text, blocks: [{ type: 'text', content: text }] },
    metadata: {},
  };
}

describe('assessCompletionState', () => {
  it('abstains when the run has no observable activity', () => {
    expect(assessmentFor({ steps: [] }).kind).toBe('abstain');
  });

  it('is final_answer when a terminal answer is present', () => {
    const assessment = assessmentFor({
      finalAnswer: 'Here is the answer.',
      steps: [step(0, { title: 'think' })],
    });
    expect(assessment.kind).toBe('final_answer');
  });

  // --- Key test 1: the SAME no-final trajectory, mode unknown ---
  it('abstains (never upgrades fact-layer unknown) when the completion mode is unknown', () => {
    // Coverage is complete and the run looks like it ended, but the fact layer
    // declared no completion protocol. A missing final text must NOT be promoted
    // to a confirmed-absent defect.
    const assessment = assessmentFor({
      finalAnswer: null,
      steps: [step(0, { title: 'think', outputPreview: 'working...' })],
      completionMode: 'unknown',
      authoritativeRunEnded: true,
    });
    expect(assessment).toEqual({ kind: 'abstain', reason: 'unknown_mode' });
  });

  it('abstains on structured-terminal runs: a root-boundary signal closes the run', () => {
    const assessment = assessmentFor({
      finalAnswer: null,
      steps: [step(0, { title: 'think', outputPreview: 'working...' })],
      completionMode: 'structured-terminal',
      authoritativeRunEnded: true,
    });
    expect(assessment).toEqual({ kind: 'abstain', reason: 'structured_terminal' });
  });

  // --- Key test 2: explicit final-required mode + confirmed run end ---
  it('is confirmed_absent only when a final-required mode is in force AND the run ended authoritatively', () => {
    const assessment = assessmentFor({
      finalAnswer: null,
      steps: [step(0, { title: 'think', outputPreview: 'working...' })],
      completionMode: 'final-message',
      authoritativeRunEnded: true,
    });
    expect(assessment.kind).toBe('confirmed_absent');
  });

  it('treats `either` as final-required: confirmed_absent when the run ended authoritatively', () => {
    const assessment = assessmentFor({
      finalAnswer: null,
      steps: [step(0, { title: 'think', outputPreview: 'working...' })],
      completionMode: 'either',
      authoritativeRunEnded: true,
    });
    expect(assessment.kind).toBe('confirmed_absent');
  });

  it('abstains when the final-required mode is in force but the run has NOT authoritatively ended', () => {
    // stepCount exceeds sampled steps: coverage is incomplete, so the tail may
    // still hold the missing answer even though the mode requires one.
    const assessment = assessmentFor({
      finalAnswer: null,
      steps: [step(0, { title: 'think' })],
      stepCount: 5,
      completionMode: 'final-message',
      authoritativeRunEnded: false,
    });
    expect(assessment).toEqual({ kind: 'abstain', reason: 'run_not_ended' });
  });

  it('is user_termination when the user closes the conversation at the tail', () => {
    const base = trajectory({
      finalAnswer: null,
      steps: [step(0, { title: 'read_file', toolName: 'read_file' })],
      userGoal: 'Check the config.',
      completionMode: 'final-message',
      authoritativeRunEnded: true,
    });
    const closingUser: ConversationTrajectoryEvent = {
      id: 'event-close',
      parentId: null,
      sequence: 99,
      kind: 'input_message',
      status: 'ok',
      title: 'user message',
      source: { kind: 'message', traceId: 'trace-1', spanId: 'span-close', parentSpanId: null },
      time: { startMs: 1999, endMs: 2000 },
      genAi: (() => {
        const g = emptyConversationGenAiSemantics();
        g.content.inputMessages = [{ role: 'user', content: 'All set, thanks!' }];
        return g;
      })(),
      mcp: null,
      content: { role: 'user', text: 'All set, thanks!', blocks: [] },
      metadata: {},
    };
    const withClose: ConversationTrajectoryEvidence = {
      ...base,
      events: [...base.events, closingUser],
      terminal: {
        ...base.terminal,
        completionMode: 'final-message',
        authoritativeRunEnded: true,
      },
    };
    expect(assessCompletionState(buildDetectorInput(withClose)).kind).toBe('user_termination');
  });

  it('is structured_handoff when a successful terminal transfer is the tail work event', () => {
    const assessment = assessmentFor({
      finalAnswer: null,
      steps: [step(0, { title: 'transfer_to_human', toolName: 'transfer_to_human' })],
      completionMode: 'final-message',
      authoritativeRunEnded: true,
    });
    expect(assessment.kind).toBe('structured_handoff');
  });

  it('is confirmed_absent (not interrupted) when a tool the agent invoked errors at the tail', () => {
    // A failed handoff the agent itself called is agent activity ending without
    // an answer — a real missing-answer case under a final-required mode, not
    // a runtime cutoff.
    const assessment = assessmentFor({
      finalAnswer: null,
      steps: [
        step(0, { title: 'transfer_to_human', toolName: 'transfer_to_human', isError: true }),
      ],
      completionMode: 'final-message',
      authoritativeRunEnded: true,
    });
    expect(assessment.kind).toBe('confirmed_absent');
  });

  it('abstains (runtime_interruption) when a runtime-origin boundary cuts the run short', () => {
    const base = trajectory({
      finalAnswer: null,
      steps: [step(0, { title: 'read_file', toolName: 'read_file' })],
      completionMode: 'final-message',
      authoritativeRunEnded: true,
    });
    const cut = {
      ...base,
      events: [...base.events, runtimeBoundaryEvent(2, 'runtime event', 'Process died')],
      terminal: {
        ...base.terminal,
        completionMode: 'final-message',
        authoritativeRunEnded: true,
      },
    };
    expect(assessCompletionState(buildDetectorInput(cut))).toEqual({
      kind: 'abstain',
      reason: 'runtime_interruption',
    });
  });
});
