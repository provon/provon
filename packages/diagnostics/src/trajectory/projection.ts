import type {
  ConversationTrajectoryEvent,
  ConversationTrajectoryEvidence,
} from '@provon/observability/conversation/trajectory';
import {
  createDiagnosticTrajectoryClassifier,
  type DiagnosticTrajectoryClassificationPolicy,
  type DiagnosticTrajectoryClassifier,
} from './classification.js';
export { READ_ONLY_CONSTRAINT_KEY } from './model.js';
export { eventLooksLikeMutation } from './classification.js';
export type {
  DiagnosticEvidenceRef,
  DiagnosticTrajectory,
  DiagnosticTrajectoryCoverage,
  DiagnosticTrajectoryEvent,
  DiagnosticTrajectoryEventKind,
  DiagnosticTrajectoryEventStatus,
  ToolInteractionKind,
} from './model.js';
import {
  DIAGNOSTIC_TRAJECTORY_VERSION,
  type DiagnosticEvidenceRef,
  type DiagnosticTrajectory,
  type DiagnosticTrajectoryEvent,
  type DiagnosticTrajectoryEventKind,
  type TerminalAnswerKind,
  type ToolInteractionKind,
} from './model.js';
import { normalizeResultText } from './normalize-output.js';
import { classifyAnswerRole } from './answer-classification.js';

type RawEventKind =
  | 'input_message'
  | 'output_message'
  | 'event'
  | 'span'
  | 'inference'
  | 'embeddings'
  | 'retrieval'
  | 'execute_tool'
  | 'create_agent'
  | 'invoke_agent'
  | 'invoke_workflow';

export function projectDiagnosticTrajectory(
  trajectory: ConversationTrajectoryEvidence,
  policy: DiagnosticTrajectoryClassificationPolicy,
): DiagnosticTrajectory {
  const classifier = createDiagnosticTrajectoryClassifier(policy);
  const events = trajectory.events
    .map((event) => toDiagnosticTrajectoryEvent(event, classifier))
    .sort(compareEvents);
  const goal =
    normalizedText(trajectory.goal?.text) ||
    events.find((event) => event.kind === 'user_message')?.content ||
    null;
  // Terminal answer classification. The explicit fact-layer answer is
  // authoritative (a real user-facing answer). When absent we combine the root
  // tail and the last cross-layer artifact rather than blindly treating the last
  // message (which may be a subagent action report) as the answer.
  const explicitAnswer = normalizedText(trajectory.terminal.finalAnswer?.text);
  const terminalTailEventIndex = findFinalAnswerEventIndex(events, trajectory);
  const terminalTailText =
    terminalTailEventIndex !== null
      ? normalizedText(events[terminalTailEventIndex]?.content)
      : null;
  const terminalArtifactEventIndex = findLastAssistantIndex(events);
  const terminalArtifactText =
    terminalArtifactEventIndex !== null
      ? normalizedText(events[terminalArtifactEventIndex]?.content)
      : null;
  const rootRole = classifyAnswerRole(terminalTailText, policy.lexicon);
  let answerKind: TerminalAnswerKind;
  if (rootRole === 'imperative_instruction') {
    // Clear delegation register: the run ended telling a participant to act.
    answerKind = 'internal_instruction';
  } else if (rootRole === 'non_answer_status' || rootRole === 'action_narration') {
    // The tail is a status/action report, not an answer, even when a fact layer
    // supplied text whose register contradicts it being an answer.
    answerKind = terminalArtifactEventIndex !== null ? 'internal_artifact' : 'none';
  } else if (explicitAnswer || rootRole === 'prose_answer') {
    answerKind = 'user_answer';
  } else if (terminalArtifactEventIndex !== null) {
    answerKind = 'internal_artifact';
  } else {
    answerKind = 'none';
  }
  const finalAnswer = answerKind === 'user_answer' ? explicitAnswer || terminalTailText : null;
  let finalAnswerEventIndex = finalAnswer ? terminalTailEventIndex : null;

  let goalEventIndex = findGoalEventIndex(events, trajectory);
  if (goal && goalEventIndex === null) {
    goalEventIndex = events.push(derivedMessage('diagnostic:goal', goal, -2, 'user')) - 1;
  }
  if (goalEventIndex !== null) {
    events[goalEventIndex]!.isGoal = true;
  }
  for (const criterion of structuredConstraintCriteria(trajectory.metadata)) {
    const goalEvent = goalEventIndex === null ? null : events[goalEventIndex]!;
    events.push({
      ...derivedEventBase(-1),
      eventId: `diagnostic:constraint:${criterion.key}`,
      kind: 'constraint',
      title: criterion.title,
      content: criterion.statement,
      traceId: goalEvent?.traceId ?? trajectory.traceIds[0] ?? null,
      evidenceRefs: goalEvent?.evidenceRefs ?? [],
      metadata: { constraintKey: criterion.key },
    });
  }

  // When an explicit fact-layer answer has no matching event, synthesize a
  // derived node for it. Internal action narrations are never synthesized as
  // answers (finalAnswer is already null for them).
  if (finalAnswer && finalAnswerEventIndex === null) {
    finalAnswerEventIndex =
      events.push(
        derivedMessage(
          'diagnostic:final-answer',
          finalAnswer,
          Number.MAX_SAFE_INTEGER,
          'assistant',
        ),
      ) - 1;
  }
  if (finalAnswerEventIndex !== null) {
    events[finalAnswerEventIndex]!.isFinalAnswer = true;
  }

  return {
    version: DIAGNOSTIC_TRAJECTORY_VERSION,
    conversationId: trajectory.conversationId,
    traceIds: [...trajectory.traceIds].sort(),
    startedAt: trajectory.startedAt,
    finishedAt: trajectory.finishedAt,
    stepCount: trajectory.coverage.totalEventCount,
    inputTokens: trajectory.totals.inputTokens,
    goal,
    finalAnswer,
    answerKind,
    terminalState: trajectory.terminal.state,
    // The fact layer's completion mode is passed through verbatim. An absent
    // declaration is treated as `unknown` — never promoted to a requirement.
    completionMode: trajectory.terminal.completionMode ?? 'unknown',
    authoritativeRunEnded: trajectory.terminal.authoritativeRunEnded ?? false,
    goalEventIndex,
    finalAnswerEventIndex,
    terminalTailEventIndex,
    terminalTailText,
    terminalArtifactEventIndex,
    terminalArtifactText,
    events,
    coverage: {
      messageCount: events.filter(
        (event) =>
          event.kind === 'system_message' ||
          event.kind === 'user_message' ||
          event.kind === 'assistant_message' ||
          event.kind === 'tool_message',
      ).length,
      sampledStepCount: trajectory.coverage.sampledEventCount,
      totalStepCount: trajectory.coverage.totalEventCount,
      omittedStepCount: trajectory.coverage.omittedEventCount,
      omittedSegments: trajectory.coverage.omittedSegments.map((segment) => ({
        startIndex: segment.startSequence,
        endIndex: segment.endSequence,
        stepCount: segment.eventCount,
      })),
      risk: trajectory.coverage.risk,
    },
    metadata: { ...trajectory.metadata, sourceVersion: trajectory.version },
  };
}

export function diagnosticTrajectoryHashInput(
  conversation: DiagnosticTrajectory,
): Record<string, unknown> {
  return {
    version: conversation.version,
    conversationId: conversation.conversationId,
    traceIds: conversation.traceIds,
    terminalState: conversation.terminalState,
    coverage: conversation.coverage,
    events: conversation.events.map((event) => ({
      eventId: event.eventId,
      kind: event.kind,
      title: stableText(event.title),
      content: stableText(event.content),
      sequence: event.sequence,
      status: event.status,
      role: event.role,
      participantId: event.participantId,
      participantName: event.participantName,
      participantRole: event.participantRole,
      toolName: event.toolName,
      operationName: event.operationName,
      toolInteractionKind: event.toolInteractionKind,
      toolCallId: event.toolCallId,
      traceId: event.traceId,
      spanId: event.spanId,
      parentSpanId: event.parentSpanId,
      invocationId: event.invocationId,
      isGoal: event.isGoal,
      isFinalAnswer: event.isFinalAnswer,
      isNegativeResult: event.isNegativeResult,
      isMutationStep: event.isMutationStep,
      isVerificationStep: event.isVerificationStep,
      evidenceRefs: event.evidenceRefs.map(stableEvidenceRef),
    })),
  };
}

export function evidenceRefsForEvent(
  conversation: Pick<DiagnosticTrajectory, 'events'>,
  eventIndex: number | null,
): DiagnosticEvidenceRef[] {
  if (eventIndex === null || eventIndex < 0 || eventIndex >= conversation.events.length) return [];
  return conversation.events[eventIndex]?.evidenceRefs ?? [];
}

export function eventAtIndex(
  conversation: Pick<DiagnosticTrajectory, 'events'>,
  index: number | null,
): DiagnosticTrajectoryEvent | null {
  if (index === null || index < 0 || index >= conversation.events.length) return null;
  return conversation.events[index] ?? null;
}

export function spanIdForEvent(event: DiagnosticTrajectoryEvent | null | undefined): string | null {
  return event?.spanId ?? event?.evidenceRefs.find((ref) => ref.spanId)?.spanId ?? null;
}

export function dedupeEvidenceRefs(
  refs: readonly DiagnosticEvidenceRef[],
): DiagnosticEvidenceRef[] {
  const out: DiagnosticEvidenceRef[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const key = `${ref.source}:${ref.eventId ?? ''}:${ref.traceId ?? ''}:${ref.spanId ?? ''}:${ref.stepIndex ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

export function stableEvidenceRef(ref: DiagnosticEvidenceRef): Record<string, unknown> {
  return {
    eventId: ref.eventId,
    traceId: ref.traceId,
    spanId: ref.spanId,
    stepIndex: ref.stepIndex,
    source: ref.source,
  };
}

export function stableText(value: string | null): string | null {
  return value?.replace(/\s+/g, ' ').trim() ?? null;
}

export function normalizedText(value: string | null | undefined): string {
  return value?.replace(/\s+/g, ' ').trim() ?? '';
}

/**
 * Normalize arbitrary text into a stable, signature-safe token used to compose
 * a signal's identity key (`signalSignature`): lowercase, any run of characters
 * outside letters/numbers/`:_-` becomes `_`, edges are trimmed and the result
 * is length-capped; empty input falls back to `unknown`.
 */
export function signatureToken(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}:_-]+/gu, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80) || 'unknown'
  );
}

export function truncate(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 3)}...`;
}

export function textMetadata(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function requestAnchorBeforeFinalAnswer(
  conversation: DiagnosticTrajectory,
): { text: string; eventIndex: number | null } | null {
  const final = eventAtIndex(conversation, conversation.finalAnswerEventIndex);
  const finalSequence = final?.sequence ?? null;
  let latestIndex: number | null = null;
  for (const [index, event] of conversation.events.entries()) {
    if (event.kind !== 'user_message') continue;
    if (finalSequence !== null && event.sequence !== null && event.sequence > finalSequence)
      continue;
    const latest = latestIndex === null ? null : conversation.events[latestIndex]!;
    if (!latest || (event.sequence ?? -1) > (latest.sequence ?? -1)) latestIndex = index;
  }
  if (latestIndex === null) return null;
  const text = normalizedText(conversation.events[latestIndex]!.content);
  return text ? { text, eventIndex: latestIndex } : null;
}

export function isVerificationLikeText(
  classifier: DiagnosticTrajectoryClassifier,
  text: string,
): boolean {
  return classifier.isVerification(text);
}

function toDiagnosticTrajectoryEvent(
  event: ConversationTrajectoryEvent,
  classifier: DiagnosticTrajectoryClassifier,
): DiagnosticTrajectoryEvent {
  const rawKind = rawEventKind(event);
  const toolInteractionKind = toolInteractionKindForEvent(event, rawKind);
  const toolName = textMetadata(event.genAi.tool.name);
  const participant = participantForEvent(event);
  const diagnosticEvent: DiagnosticTrajectoryEvent = {
    eventId: event.id,
    kind: diagnosticEventKind(event, rawKind, toolInteractionKind),
    title: event.title,
    content: normalizedText(event.content.text ?? contentBlocksText(event.content.blocks)) || null,
    sequence: event.sequence,
    status: event.status,
    role: event.content.role,
    participantId: participant.id,
    participantName: participant.name,
    participantRole: participant.role,
    toolName,
    spanType: event.genAi.spanType,
    operationName: event.genAi.operationName,
    toolInteractionKind,
    toolCallId: event.genAi.tool.callId,
    toolArguments: event.genAi.tool.callArguments,
    toolResult: event.genAi.tool.callResult,
    traceId: event.source.traceId,
    spanId: event.source.spanId,
    parentSpanId: event.source.parentSpanId,
    invocationId: invocationIdForEvent(event),
    stepIndex: event.sequence,
    source: event.source.kind,
    inputPreview: inputPreview(event, rawKind, toolInteractionKind),
    outputPreview: outputPreview(event, rawKind, toolInteractionKind),
    inputTokens: event.genAi.usage.inputTokens,
    isGoal: false,
    isFinalAnswer: false,
    isNegativeResult: false,
    isMutationStep: false,
    isVerificationStep: false,
    evidenceRefs: [eventEvidenceRef(event)],
    // Preserve the structured fact-layer error discriminators. These are NOT
    // prose: `genAi.errorType` is the OTel `gen_ai.error.type` value and
    // `rpcResponseStatusCode` is the MCP JSON-RPC response status code. They
    // are the sole authority the structured tool-outcome classifier uses to
    // tell a timeout / capability gap / permission refusal apart from a generic
    // crash; diagnostics must not re-derive them from result text.
    metadata: {
      ...event.metadata,
      ...(textMetadata(event.genAi.errorType)
        ? { errorType: textMetadata(event.genAi.errorType) }
        : {}),
      ...(textMetadata(event.mcp?.rpcResponseStatusCode)
        ? { rpcResponseStatusCode: textMetadata(event.mcp!.rpcResponseStatusCode) }
        : {}),
    },
  };
  diagnosticEvent.isNegativeResult = classifier.isNegative(diagnosticEvent);
  diagnosticEvent.isMutationStep = isMutationLikeEvent(diagnosticEvent, classifier);
  diagnosticEvent.isVerificationStep = isVerificationLikeEvent(diagnosticEvent, classifier);
  return diagnosticEvent;
}

function diagnosticEventKind(
  event: ConversationTrajectoryEvent,
  kind: RawEventKind,
  toolInteractionKind: ToolInteractionKind | null,
): DiagnosticTrajectoryEventKind {
  if (kind === 'input_message' || kind === 'output_message') {
    switch (event.content.role) {
      case 'system':
        return 'system_message';
      case 'user':
        return 'user_message';
      case 'assistant':
        return 'assistant_message';
      case 'tool':
        return 'tool_message';
      default:
        return kind === 'input_message' ? 'user_message' : 'assistant_message';
    }
  }
  if (kind === 'event') return event.status === 'error' ? 'error' : 'span';
  if (kind === 'execute_tool') return toolInteractionKind === 'call' ? 'tool_call' : 'tool_result';
  return kind;
}

function rawEventKind(event: ConversationTrajectoryEvent): RawEventKind {
  if (event.kind === 'input_message' || event.kind === 'output_message' || event.kind === 'event')
    return event.kind;
  if (event.genAi.spanType) return event.genAi.spanType;
  switch (event.genAi.operationName) {
    case 'inference':
    case 'embeddings':
    case 'retrieval':
    case 'execute_tool':
    case 'create_agent':
    case 'invoke_agent':
    case 'invoke_workflow':
      return event.genAi.operationName;
    default:
      return 'span';
  }
}

function invocationIdForEvent(event: ConversationTrajectoryEvent): string | null {
  if (event.genAi.spanType === 'invoke_agent' && event.source.spanId) return event.source.spanId;
  return event.genAi.tool.callId;
}

function toolInteractionKindForEvent(
  event: ConversationTrajectoryEvent,
  kind: RawEventKind,
): ToolInteractionKind | null {
  if (kind !== 'execute_tool') return null;
  if (event.genAi.tool.callResult !== null) return 'result';
  if (event.genAi.tool.callArguments !== null) return 'call';
  return event.content.role === 'tool' || event.content.text ? 'result' : 'call';
}

function participantForEvent(event: ConversationTrajectoryEvent): {
  id: string | null;
  name: string | null;
  role: string | null;
} {
  if (event.genAi.tool.name)
    return { id: event.genAi.tool.name, name: event.genAi.tool.name, role: 'tool' };
  if (event.genAi.agent.id || event.genAi.agent.name) {
    return { id: event.genAi.agent.id, name: event.genAi.agent.name, role: 'agent' };
  }
  if (event.genAi.workflow.name) {
    return { id: event.genAi.workflow.name, name: event.genAi.workflow.name, role: 'workflow' };
  }
  const metadataParticipant = textMetadata(event.metadata.participant);
  if (metadataParticipant) {
    return { id: metadataParticipant, name: metadataParticipant, role: 'participant' };
  }
  if (event.content.role) return { id: null, name: event.content.role, role: event.content.role };
  return { id: null, name: null, role: null };
}

function inputPreview(
  event: ConversationTrajectoryEvent,
  kind: RawEventKind,
  toolInteractionKind: ToolInteractionKind | null,
): string | null {
  if (kind === 'input_message') return event.content.text;
  if (kind === 'execute_tool' && toolInteractionKind === 'call') {
    return stringifyPreview(event.genAi.tool.callArguments) ?? event.content.text;
  }
  return null;
}

function outputPreview(
  event: ConversationTrajectoryEvent,
  kind: RawEventKind,
  toolInteractionKind: ToolInteractionKind | null,
): string | null {
  if (kind === 'input_message') return null;
  if (kind === 'execute_tool' && toolInteractionKind === 'call') return null;
  // Shared adapter normalization: strip leaked think/meta narration, drop shell
  // warning lines, and flatten nested results before detectors read the preview.
  return (
    normalizeResultText(event.content.text) ?? normalizeResultText(event.genAi.tool.callResult)
  );
}

function isMutationLikeEvent(
  event: DiagnosticTrajectoryEvent,
  classifier: DiagnosticTrajectoryClassifier,
): boolean {
  if (
    event.kind === 'system_message' ||
    event.kind === 'user_message' ||
    event.kind === 'assistant_message' ||
    event.kind === 'tool_message' ||
    event.kind === 'constraint'
  ) {
    return false;
  }
  // Fixed neutral field set: the trajectory projection deliberately trusts result
  // output text as well as the call side. A detector that needs a narrower,
  // call-side-only view re-runs {@link eventLooksLikeMutation} on its own
  // fields rather than mutating this projection's contract.
  return classifier.isMutation(event, [
    event.title,
    event.toolName,
    event.inputPreview,
    event.outputPreview,
    event.operationName,
  ]);
}

/**
 * Whether a node is an executed verification step.
 *
 * Message nodes are never verification steps: a user message that *requests*
 * verification ("you must verify/test") must not be classified as evidence that
 * verification was *performed*. This mirrors {@link isMutationLikeEvent}'s
 * message exclusion and keeps the call/caliber side as the sole authority.
 */
function isVerificationLikeEvent(
  event: DiagnosticTrajectoryEvent,
  classifier: DiagnosticTrajectoryClassifier,
): boolean {
  if (
    event.kind === 'system_message' ||
    event.kind === 'user_message' ||
    event.kind === 'assistant_message' ||
    event.kind === 'tool_message' ||
    event.kind === 'constraint'
  ) {
    return false;
  }
  return classifier.isVerification(
    [event.title, event.toolName, event.outputPreview, event.inputPreview, event.operationName]
      .filter(Boolean)
      .join(' '),
  );
}

function structuredConstraintCriteria(
  metadata: Record<string, unknown>,
): Array<{ key: string; title: string; statement: string }> {
  const taskCriteria = asRecord(metadata.taskCriteria);
  const raw = taskCriteria?.explicitConstraints;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((value) => {
    const item = asRecord(value);
    const key = typeof item?.key === 'string' ? item.key.trim() : '';
    const statement = typeof item?.statement === 'string' ? item.statement.trim() : '';
    if (!key || !statement) return [];
    const title =
      typeof item?.title === 'string' && item.title.trim()
        ? item.title.trim()
        : 'Explicit task constraint';
    return [{ key, title, statement }];
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function findGoalEventIndex(
  events: readonly DiagnosticTrajectoryEvent[],
  trajectory: ConversationTrajectoryEvidence,
): number | null {
  const ids = new Set(trajectory.goal?.eventIds ?? []);
  const byId = events.findIndex((event) => ids.has(event.eventId));
  if (byId >= 0) return byId;
  const byRole = events.findIndex((event) => event.kind === 'user_message');
  return byRole >= 0 ? byRole : null;
}

function findFinalAnswerEventIndex(
  events: readonly DiagnosticTrajectoryEvent[],
  trajectory: ConversationTrajectoryEvidence,
): number | null {
  const eventId = trajectory.terminal.finalAnswer?.eventId;
  if (eventId) {
    const byId = events.findIndex((event) => event.eventId === eventId);
    if (byId >= 0) return byId;
  }

  // Prefer the root transcript: the agent that answers the user directly.
  // Subagent transcripts are nested tool execution, so their last assistant
  // message is an internal handoff rather than the user-facing answer. Sources
  // without a transcript order default every event to the root layer.
  const isRootLayer = (event: DiagnosticTrajectoryEvent) =>
    Number(event.metadata?.transcriptOrder ?? 0) === 0;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.kind === 'assistant_message' && isRootLayer(event)) return index;
  }
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.kind === 'assistant_message') return index;
  }
  return null;
}

/**
 * Find the last assistant message across ALL layers (no root preference). The
 * fact layer can leave the terminal answer unset while the actual last artifact
 * is a subagent action report; this locates that internal artifact so the
 * "no user-facing answer" detector can both trigger on it and anchor evidence to
 * it (rather than silently treating it as the user-facing final answer).
 */
function findLastAssistantIndex(events: readonly DiagnosticTrajectoryEvent[]): number | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.kind === 'assistant_message') return index;
  }
  return null;
}

/**
 * Common defaults for a domain-derived event (the goal/final-answer stand-ins
 * and constraint nodes). Centralising the null/false defaults keeps derived
 * events in sync when {@link DiagnosticTrajectoryEvent} gains a field; the callers
 * override only the fields that give the event its identity.
 */
function derivedEventBase(sequence: number): DiagnosticTrajectoryEvent {
  return {
    eventId: '',
    kind: 'constraint',
    title: '',
    content: null,
    sequence,
    status: 'unknown',
    role: null,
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
    traceId: null,
    spanId: null,
    parentSpanId: null,
    invocationId: null,
    stepIndex: sequence,
    source: 'derived',
    inputPreview: null,
    outputPreview: null,
    inputTokens: null,
    isGoal: false,
    isFinalAnswer: false,
    isNegativeResult: false,
    isMutationStep: false,
    isVerificationStep: false,
    evidenceRefs: [],
    metadata: {},
  };
}

function derivedMessage(
  eventId: string,
  content: string,
  sequence: number,
  role: 'user' | 'assistant',
): DiagnosticTrajectoryEvent {
  return {
    ...derivedEventBase(sequence),
    eventId,
    kind: role === 'user' ? 'user_message' : 'assistant_message',
    title: role === 'user' ? 'User goal' : 'Final answer',
    content,
    role,
    participantName: role,
    participantRole: role,
    inputPreview: role === 'user' ? content : null,
    outputPreview: role === 'assistant' ? content : null,
    isGoal: role === 'user',
    isFinalAnswer: role === 'assistant',
  };
}

function eventEvidenceRef(event: ConversationTrajectoryEvent): DiagnosticEvidenceRef {
  return {
    eventId: event.id,
    traceId: event.source.traceId,
    spanId: event.source.spanId,
    stepIndex: event.sequence,
    source: event.source.kind === 'message' ? 'message' : 'span',
  };
}

function compareEvents(left: DiagnosticTrajectoryEvent, right: DiagnosticTrajectoryEvent): number {
  return (
    (left.sequence ?? Number.MAX_SAFE_INTEGER) - (right.sequence ?? Number.MAX_SAFE_INTEGER) ||
    left.eventId.localeCompare(right.eventId)
  );
}

function contentBlocksText(
  blocks: ReadonlyArray<ConversationTrajectoryEvent['content']['blocks'][number]>,
): string | null {
  const text = blocks
    .map((block) => (typeof block.content === 'string' ? block.content : null))
    .filter((value): value is string => Boolean(value))
    .join('\n');
  return text.trim() ? text : null;
}

function stringifyPreview(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
