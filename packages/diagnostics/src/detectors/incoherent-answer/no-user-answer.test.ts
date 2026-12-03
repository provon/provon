import { describe, expect, it } from 'vitest';
import type {
  DiagnosticTrajectory,
  DiagnosticTrajectoryEvent,
  DiagnosticEvidenceRef,
} from '../../trajectory/projection.js';
import { DIAGNOSTIC_TRAJECTORY_VERSION } from '../../trajectory/projection.js';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import type { DetectorContext } from '../index.js';
import { noUserAnswerDetector } from './no-user-answer.js';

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

interface Shape {
  answerKind: DiagnosticTrajectory['answerKind'];
  tailContent: string | null;
  artifactContent: string | null;
  /** Drop both the tail and the artifact event's evidence refs (ingestion defect). */
  orphanTail?: boolean;
}

function makeShape(shape: Shape): DiagnosticTrajectory {
  const tail = ev('orchestrator_91', 91, shape.tailContent ?? '');
  const artifact = ev('websurfer_88', 88, shape.artifactContent ?? '');
  if (shape.orphanTail) {
    tail.evidenceRefs = [];
    artifact.evidenceRefs = [];
  }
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
    answerKind: shape.answerKind,
    terminalState: 'unknown',
    completionMode: 'unknown',
    authoritativeRunEnded: true,
    goalEventIndex: null,
    finalAnswerEventIndex: null,
    terminalTailEventIndex: 1,
    terminalTailText: shape.tailContent,
    terminalArtifactEventIndex: 0,
    terminalArtifactText: shape.artifactContent,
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

function run(shape: Shape) {
  const trajectory = makeShape(shape);
  const env = defaultDetectorEnvironment();
  const ctx: DetectorContext = {
    trajectory,
    ledger: buildLedger(trajectory, env),
    env,
    cue: () => undefined,
  };
  return noUserAnswerDetector.evaluate(ctx);
}

describe('noUserAnswerDetector', () => {
  it('closes an incoherent-answer observation when the run ended on an internal instruction', () => {
    const out = run({
      answerKind: 'internal_instruction',
      tailContent: 'Please fetch the page and summarize the results for me.',
      // The internal artifact itself must be anomalous (here: a consecutive token
      // loop) — a clean internal tail is not incoherent.
      artifactContent: 'Dialog dialog dialog dialog dialog dialog closed.',
    });
    expect(out).toHaveLength(1);
    const obs = out[0]!;
    expect(obs.categoryKey).toBe('incoherent-answer');
    expect(obs.stage).toBe('final-answer');
    expect(obs.title).toBe('Run ended on an internal task instruction rather than an answer');
    expect(obs.summary).toContain('internal task instruction rather than an answer');
    // Anchored to the root terminal tail; the internal artifact is secondary evidence.
    expect(obs.anchor?.eventId).toBe('orchestrator_91');
    expect(obs.evidenceRefs.map((r) => r.eventId)).toEqual(['orchestrator_91', 'websurfer_88']);
    // No scoring / repair baggage on the detection observation.
    expect(obs).not.toHaveProperty('score');
    expect(obs).not.toHaveProperty('remediationHint');
    expect(obs.assertion).toBeNull();
  });

  it('uses the internal-artifact title when the tail is a non-answer status report', () => {
    const out = run({
      answerKind: 'internal_artifact',
      tailContent: 'Action completed: wrote the file.',
      artifactContent: 'Panel panel panel panel panel panel rendered.',
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.title).toBe('Run ended on an internal artifact rather than an answer');
    expect(out[0]!.metadata.terminalAnswerKind).toBe('internal_artifact');
  });

  it('stays silent on a clean internal tail that carries no terminal anomaly', () => {
    const out = run({
      answerKind: 'internal_instruction',
      tailContent: 'Please fetch the page and summarize the results for me.',
      artifactContent: 'Fetched https://example.com: 42 rows extracted.',
    });
    expect(out).toHaveLength(0);
  });

  it('stays silent when the run produced a real user-facing answer', () => {
    const out = run({
      answerKind: 'user_answer',
      tailContent: 'The answer is 42.',
      artifactContent: null,
    });
    expect(out).toHaveLength(0);
  });

  it('stays silent when there is no terminal answer and no terminal artifact', () => {
    const out = run({ answerKind: 'none', tailContent: null, artifactContent: null });
    expect(out).toHaveLength(0);
  });

  it('abstains when the projection cannot account for the terminal tail (ingestion defect)', () => {
    const out = run({
      answerKind: 'internal_instruction',
      tailContent: 'Please fetch the page.',
      artifactContent: 'Fetched: 42 rows.',
      orphanTail: true,
    });
    expect(out).toHaveLength(0);
  });
});
