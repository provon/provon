import type {
  ConversationCompletionMode,
  ConversationGenAiSemantics,
  ConversationMessageRole,
  ConversationTrajectoryEvent,
  ConversationTrajectoryEvidence,
} from '@provon/observability/conversation/trajectory';
import type { EvidenceNodeKind } from '@provon/observability/evidence/reference';

export const CHECK_TRAJECTORY_VERSION = 'check-trajectory-v1';
export const READ_ONLY_CONSTRAINT_KEY = 'read_only_or_no_code_changes';

/** See {@link CheckTrajectory.answerKind}. */
export type TerminalAnswerKind =
  | 'user_answer'
  | 'internal_instruction'
  | 'internal_artifact'
  | 'none';

export type CheckTrajectoryEventKind = Exclude<EvidenceNodeKind, 'user_goal' | 'final_answer'>;
export type CheckTrajectoryEventStatus = 'ok' | 'error' | 'empty' | 'unknown';
export type ToolInteractionKind = 'call' | 'result';

export interface CheckEvidenceRef {
  eventId: string | null;
  traceId: string | null;
  spanId: string | null;
  stepIndex: number | null;
  source: 'message' | 'span' | 'derived';
}

export interface CheckTrajectoryEvent {
  eventId: string;
  kind: CheckTrajectoryEventKind;
  title: string;
  content: string | null;
  sequence: number | null;
  status: CheckTrajectoryEventStatus;
  role: ConversationMessageRole | null;
  participantId: string | null;
  participantName: string | null;
  participantRole: string | null;
  toolName: string | null;
  spanType: ConversationGenAiSemantics['spanType'];
  operationName: string | null;
  toolInteractionKind: ToolInteractionKind | null;
  toolCallId: string | null;
  toolArguments: unknown;
  toolResult: unknown;
  traceId: string | null;
  spanId: string | null;
  parentSpanId: string | null;
  invocationId: string | null;
  stepIndex: number | null;
  source: ConversationTrajectoryEvent['source']['kind'] | 'derived';
  inputPreview: string | null;
  outputPreview: string | null;
  inputTokens: number | null;
  isGoal: boolean;
  isFinalAnswer: boolean;
  isNegativeResult: boolean;
  isMutationStep: boolean;
  isVerificationStep: boolean;
  evidenceRefs: CheckEvidenceRef[];
  metadata: Record<string, unknown>;
}

export interface CheckTrajectoryCoverage {
  messageCount: number;
  sampledStepCount: number;
  totalStepCount: number;
  omittedStepCount: number;
  omittedSegments: Array<{ startIndex: number; endIndex: number; stepCount: number }>;
  risk: ConversationTrajectoryEvidence['coverage']['risk'];
}

/** Checks-specific, intentionally lossy read model projected from conversation evidence. */
export interface CheckTrajectory {
  version: typeof CHECK_TRAJECTORY_VERSION;
  conversationId: string;
  traceIds: string[];
  startedAt: number;
  finishedAt: number | null;
  stepCount: number;
  inputTokens: number;
  goal: string | null;
  finalAnswer: string | null;
  /**
   * Terminal answer situation, combining the root tail and the last execution
   * artifact:
   * - `user_answer`          — the root tail is a user-facing prose answer;
   * - `internal_instruction` — the run ended with the root still instructing a
   *                            participant (no answer synthesized);
   * - `internal_artifact`   — the root tail is a non-answer status and the only
   *                            terminal artifact is an internal action/raw report;
   * - `none`                 — no answer and no terminal artifact.
   * `finalAnswer` is populated only for `user_answer`.
   */
  answerKind: TerminalAnswerKind;
  terminalState: 'completed' | 'failed' | 'no_terminal_answer' | 'unknown';
  completionMode: ConversationCompletionMode;
  authoritativeRunEnded: boolean;
  goalEventIndex: number | null;
  finalAnswerEventIndex: number | null;
  /** The last root assistant message regardless of whether it is a real answer. */
  terminalTailEventIndex: number | null;
  terminalTailText: string | null;
  /** The last assistant message across all layers (internal artifact anchor). */
  terminalArtifactEventIndex: number | null;
  /** Text of {@link CheckTrajectory.terminalArtifactEventIndex}. */
  terminalArtifactText: string | null;
  events: CheckTrajectoryEvent[];
  coverage: CheckTrajectoryCoverage;
  metadata: Record<string, unknown>;
}
