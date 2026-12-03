import { describe, expect, it } from 'vitest';
import type {
  DiagnosticTrajectory,
  DiagnosticTrajectoryEvent,
  DiagnosticEvidenceRef,
} from '../../trajectory/projection.js';
import { DIAGNOSTIC_TRAJECTORY_VERSION } from '../../trajectory/projection.js';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import type { EvidenceCue, DetectorContext } from '../index.js';
import { handoffInstructionCueDetector } from './handoff-instruction.js';

function ref(eventId: string, stepIndex: number): DiagnosticEvidenceRef {
  return { eventId, traceId: 'trace-test', spanId: `span-${eventId}`, stepIndex, source: 'span' };
}

function ev(eventId: string, sequence: number, content: string): DiagnosticTrajectoryEvent {
  return {
    eventId,
    kind: 'assistant_message',
    title: '',
    content,
    sequence,
    status: 'ok',
    role: 'assistant',
    participantId: null,
    participantName: null,
    participantRole: null,
    toolName: null,
    spanType: null,
    operationName: null,
    toolInteractionKind: null,
    toolCallId: null,
    toolArguments: null,
    toolResult: null,
    traceId: 'trace-test',
    spanId: `span-${eventId}`,
    parentSpanId: null,
    invocationId: null,
    stepIndex: sequence,
    source: 'span',
    inputPreview: null,
    outputPreview: null,
    inputTokens: null,
    isGoal: false,
    isFinalAnswer: false,
    isNegativeResult: false,
    isMutationStep: false,
    isVerificationStep: false,
    evidenceRefs: [ref(eventId, sequence)],
    metadata: {},
  };
}

function makeShape(answerKind: DiagnosticTrajectory['answerKind']): DiagnosticTrajectory {
  const tail = ev('orchestrator_81', 81, 'Please fetch the page and summarize it for me.');
  const artifact = ev('websurfer_83', 83, 'Fetched: 12 rows.');
  const events = [artifact, tail];
  return {
    version: DIAGNOSTIC_TRAJECTORY_VERSION,
    conversationId: 'conv-test',
    traceIds: ['trace-test'],
    startedAt: 0,
    finishedAt: null,
    stepCount: events.length,
    inputTokens: 0,
    goal: null,
    finalAnswer: null,
    answerKind,
    terminalState: 'unknown',
    completionMode: 'unknown',
    authoritativeRunEnded: true,
    goalEventIndex: null,
    finalAnswerEventIndex: null,
    terminalTailEventIndex: 1,
    terminalTailText: tail.content,
    terminalArtifactEventIndex: 0,
    terminalArtifactText: artifact.content,
    events,
    coverage: {
      messageCount: 2,
      sampledStepCount: events.length,
      totalStepCount: events.length,
      omittedStepCount: 0,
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
    metadata: {},
  };
}

function run(answerKind: DiagnosticTrajectory['answerKind']) {
  const trajectory = makeShape(answerKind);
  const env = defaultDetectorEnvironment();
  const cues: EvidenceCue[] = [];
  const ctx: DetectorContext = {
    trajectory,
    ledger: buildLedger(trajectory, env),
    env,
    cue: (input) => {
      cues.push({
        id: 'cue-test',
        detectorKey: handoffInstructionCueDetector.key,
        marker: input.marker,
        eventId: input.event.eventId,
        spanId: input.event.spanId,
        stepIndex: input.event.stepIndex,
        quote: input.quote ?? null,
        payload: input.payload ?? null,
      });
    },
  };
  return { observations: handoffInstructionCueDetector.evaluate(ctx), cues };
}

describe('handoffInstructionCueDetector', () => {
  it('emits a neutral handoff_instruction cue on the terminal tail and never an observation', () => {
    const { observations, cues } = run('internal_instruction');
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(1);
    expect(cues[0]!.marker).toBe('handoff_instruction');
    expect(cues[0]!.eventId).toBe('orchestrator_81');
    // The cue carries no FindingType verdict by construction.
    expect('categoryKey' in cues[0]!).toBe(false);
  });

  it('emits no cue when the run ended on an internal artifact (not a delegation instruction)', () => {
    const { observations, cues } = run('internal_artifact');
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });

  it('emits no cue when the run produced a user-facing answer', () => {
    const { observations, cues } = run('user_answer');
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });
});
