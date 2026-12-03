/**
 * Pure projection: ATD transcript format -> ConversationTrajectoryEvidence.
 *
 * This module is IO-free and side-effect free. It contains only the mapping
 * from ATD raw events to the trajectory diagnosis
 * consumes. The benchmark runner (diagnosis.ts) owns file IO, scoring, and finding
 * type mapping; this module owns neither.
 *
 * Fidelity boundary (see ATD transcript-event schema): an ATD event formally
 * carries only `id`, `role` (system|user|assistant|tool), `participant`, and a
 * `content[]` of four block kinds (text | reasoning | tool_call |
 * tool_call_response). The format defines NO terminal marker, NO per-event
 * success/error status, NO handoff/delegation edge, and NO cross-transcript
 * parent relationship. This projection therefore:
 *   - projects terminal as `unknown` (it never reads final/assistant prose to
 *     guess completed/failed/no-answer);
 *   - leaves every event status `unknown` (it never reads tool-result or
 *     runtime text to guess ok/error/business-rejection, and does not fabricate
 *     an `ok` to please downstream consumers);
 *   - orders events only by within-transcript input order and the deterministic
 *     transcript container order; it never parses id suffixes to reconstruct a
 *     cross-transcript chronology the format does not declare;
 *   - never synthesizes an invoke_agent / handoff span from prose such as
 *     "next speaker" or a ledger `next_speaker` field.
 * Anything not directly declared by the format is `unknown`, not inferred.
 */
import {
  emptyConversationGenAiSemantics,
  type ConversationContentBlock,
  type ConversationGenAiSemantics,
  type ConversationMessageRole,
  type ConversationTrajectoryEvent,
  type ConversationTrajectoryEventStatus,
  type ConversationTrajectoryEvidence,
} from '../../packages/observability/src/conversation/trajectory.js';
import {
  firstString,
  isGenericParticipant,
  isRecord,
  stableId,
  stringifyValue,
} from './record-helpers.js';

export interface AtdTask {
  caseId: string;
  source: { name: string; trajectoryId: string };
  input: { instruction: string };
}

export interface AtdToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export interface AtdToolResult {
  id: string;
  result: unknown;
}

export interface AtdEvent {
  id: string;
  transcriptId: string;
  transcriptPath: string;
  transcriptOrder: number;
  localIndex: number;
  role: 'system' | 'user' | 'assistant' | 'tool';
  participant: string;
  blocks: ConversationContentBlock[];
  text: string;
  /** Every tool call in the turn (a turn may issue parallel tool calls). */
  toolCalls: AtdToolCall[];
  /** Every tool result in the turn. */
  toolResults: AtdToolResult[];
  /**
   * For a call span exploded from a parallel-call turn, the id of the turn it
   * belongs to (the anchor gold evidence points at). Absent on normal events.
   */
  turnEventId?: string;
}

export interface AtdTranscript {
  id: string;
  path: string;
  order: number;
  events: AtdEvent[];
}

/**
 * The result of projecting one ATD case: the conversation trajectory
 * diagnosis consumes, PLUS the single source of truth for stable event ids on
 * the submission wire.
 *
 * Exploding parallel-call turns into one span per call happens EXACTLY here,
 * once. The runner and the submission export must never re-explode the raw
 * transcripts or recompute a span→turn alias map themselves; they reuse the
 * bookkeeping this projection returns:
 *
 *   - {@link turnAnchorIds}: the set of turn-anchor ids gold evidence
 *     points at. A submission evidence id MUST belong to this set.
 *   - {@link resolveEventId}: map any projected trajectory event id (including
 *     an exploded parallel-call span id like `<turnId>__call_00`) onto its
 *     turn-anchor id. Identity for turn-level events.
 */
export interface TrajectoryProjection {
  trajectory: ConversationTrajectoryEvidence;
  turnAnchorIds: ReadonlySet<string>;
  resolveEventId: (projectedEventId: string) => string;
}

/**
 * Normalize one raw ATD event row into the projection's event shape.
 *
 * This is a pure structural mapping from the four formal ATD content-block
 * kinds; it reads no prose for control-flow meaning.
 */
export function normalizeAtdEvent(
  value: unknown,
  context: {
    transcriptId: string;
    transcriptPath: string;
    transcriptOrder: number;
    localIndex: number;
  },
): AtdEvent {
  if (!isRecord(value)) throw new Error(`Invalid ATD event: ${JSON.stringify(value)}`);
  const id = requiredString(value.id, 'event.id');
  const role = requiredString(value.role, `${id}.role`);
  if (!isAtdRole(role)) throw new Error(`Invalid role ${role} on ${id}`);
  const participant = requiredString(value.participant, `${id}.participant`);
  const rawBlocks = Array.isArray(value.content) ? value.content : [];
  const toolCalls: AtdToolCall[] = [];
  const toolResults: AtdToolResult[] = [];
  const blocks: ConversationContentBlock[] = [];
  const textParts: string[] = [];

  for (const [blockIndex, rawBlock] of rawBlocks.entries()) {
    if (!isRecord(rawBlock)) throw new Error(`Invalid content block ${id}[${blockIndex}]`);
    const type = requiredString(rawBlock.type, `${id}.content[${blockIndex}].type`);
    if (type === 'tool_call') {
      const call = {
        id: requiredString(rawBlock.id, `${id}.tool_call.id`),
        name: requiredString(rawBlock.name, `${id}.tool_call.name`),
        arguments: rawBlock.arguments ?? {},
      };
      toolCalls.push(call);
      blocks.push({ type, id: call.id, name: call.name, content: call.arguments });
      continue;
    }
    if (type === 'tool_call_response') {
      const result = {
        id: requiredString(rawBlock.id, `${id}.tool_result.id`),
        result: rawBlock.result,
      };
      toolResults.push(result);
      blocks.push({ type, id: result.id, content: toolResultText(rawBlock.result) });
      continue;
    }
    const content = firstString(rawBlock.text) ?? firstString(rawBlock.content) ?? '';
    blocks.push({ type, content });
    if (content) textParts.push(content);
  }

  return {
    id,
    ...context,
    role,
    participant,
    blocks,
    text: textParts.join('\n').trim(),
    toolCalls,
    toolResults,
  };
}

/**
 * Expand turns that issued parallel tool calls.
 *
 * A single assistant turn may carry several `tool_call` blocks. The exploded
 * trajectory models each as its own `execute_tool` call span, so such a turn is
 * split into one call event per tool call (id `<turnId>__call_NN`, which sorts
 * after the turn and keeps call order; the original call id is preserved on
 * `toolCalls[0].id` so a later result can still link to it). Each split span
 * records `turnEventId` — the turn id that gold evidence anchors at.
 *
 * No turn-level text event is emitted: a tool-calling turn is not a user-facing
 * answer, and promoting its prose to an `output_message` would make answer-
 * degradation detectors treat mid-run narration as the final answer.
 *
 * Turns with at most one tool call pass through unchanged.
 */
export function explodeAtdEvents(events: readonly AtdEvent[]): AtdEvent[] {
  const result: AtdEvent[] = [];
  for (const event of events) {
    if (event.toolCalls.length <= 1) {
      result.push(event);
      continue;
    }
    event.toolCalls.forEach((call, index) => {
      const callBlock: ConversationContentBlock = {
        type: 'tool_call',
        id: call.id,
        name: call.name,
        content: call.arguments,
      };
      result.push({
        ...event,
        id: `${event.id}__call_${String(index).padStart(2, '0')}`,
        blocks: [callBlock],
        text: '',
        toolCalls: [call],
        toolResults: [],
        turnEventId: event.id,
      });
    });
  }
  return result;
}

/**
 * Project ATD task + transcripts into normalized trajectory evidence, owning the
 * parallel-call explosion exactly once and returning the stable event-id index
 * the submission wire needs.
 */
export function toTrajectory(
  task: AtdTask,
  transcripts: readonly AtdTranscript[],
): TrajectoryProjection {
  const baseTime = 1_700_000_000_000;
  const orderedEvents = explodeAtdEvents(
    transcripts.flatMap((transcript) => transcript.events),
  ).sort(compareAtdEvents);
  // Stable event-id bookkeeping, built once from the single explosion pass. An
  // exploded parallel-call span carries `turnEventId` (the turn anchor gold
  // points at); every other event maps to itself. This is the ONLY place the
  // span→turn mapping is derived — the runner and export reuse it verbatim.
  const turnAnchorByProjectedId = new Map<string, string>();
  for (const event of orderedEvents) {
    turnAnchorByProjectedId.set(event.id, event.turnEventId ?? event.id);
  }
  const turnAnchorIds = new Set(turnAnchorByProjectedId.values());
  const resolveEventId = (projectedEventId: string): string =>
    turnAnchorByProjectedId.get(projectedEventId) ?? projectedEventId;
  // Structural linkage only: a tool_call_response block references the
  // tool_call block it answers by `id`, scoped to the transcript that emitted
  // it. The ATD format defines no other parent edge.
  const callsById = new Map<string, AtdEvent>();
  for (const event of orderedEvents) {
    const call = event.toolCalls[0];
    if (call) callsById.set(`${event.transcriptId}:${call.id}`, event);
  }
  const events = orderedEvents.map((event, sequence) => {
    const traceId = traceIdFor(task.caseId, event.transcriptId);
    const toolResult = event.toolResults[0];
    const linkedCallEvent = toolResult
      ? (callsById.get(`${event.transcriptId}:${toolResult.id}`) ?? null)
      : null;
    // Guard against a self-parent: an event that carries both a call and its own
    // response would otherwise resolve its parent to itself. Such a turn has no
    // parent edge in the format, so leave the parent null.
    const callEvent = linkedCallEvent && linkedCallEvent.id !== event.id ? linkedCallEvent : null;
    const startedAt = baseTime + sequence * 2;
    return {
      id: event.id,
      parentId: callEvent?.id ?? null,
      sequence,
      kind: trajectoryEventKind(event),
      // The ATD format carries no per-event success/error status. We never read
      // tool-result or runtime prose to flip this to 'error', and we do not
      // paper over the absence with a fabricated 'ok'. The format gives no
      // opinion, so the honest projection is 'unknown'.
      status: 'unknown' satisfies ConversationTrajectoryEventStatus,
      title: eventTitle(event),
      source: {
        kind: 'message' as const,
        traceId,
        spanId: event.id,
        parentSpanId: callEvent?.id ?? null,
      },
      time: { startMs: startedAt, endMs: startedAt + 1 },
      genAi: genAiForAtdEvent(event, callEvent),
      mcp: null,
      content: {
        role: messageRole(event),
        text: eventText(event),
        blocks: event.blocks,
      },
      metadata: {
        transcriptId: event.transcriptId,
        transcriptPath: event.transcriptPath,
        transcriptOrder: event.transcriptOrder,
        localIndex: event.localIndex,
        participant: event.participant,
        sourceTrajectoryId: task.source.trajectoryId,
      },
    } satisfies ConversationTrajectoryEvent;
  });
  const traceIds = transcripts.map((transcript) => traceIdFor(task.caseId, transcript.id));
  const rootTranscript = transcripts[0];
  const userGoalEvents = rootTranscript?.events.filter((event) => event.role === 'user') ?? [];
  const userGoal =
    userGoalEvents
      .map((event) => event.text)
      .filter(Boolean)
      .join('\n') || task.input.instruction;

  const trajectory: ConversationTrajectoryEvidence = {
    version: 'conversation-trajectory-v2',
    conversationId: task.caseId,
    traceIds,
    rootEventIds: events.filter((event) => event.parentId === null).map((event) => event.id),
    startedAt: baseTime,
    finishedAt: baseTime + Math.max(1, events.length * 2),
    events,
    goal: {
      text: userGoal,
      eventIds: userGoalEvents.map((event) => event.id),
    },
    // ATD defines no terminal marker, final-answer field, or stop protocol.
    // We therefore never promote a last assistant/runtime message to the
    // terminal final answer and never regex its wording for success/failure.
    // It also declares NO completion contract, so the fact-layer contract is
    // `unknown`: terminal-answer detectors abstain by construction rather than
    // via any ATD source/case special-case.
    terminal: {
      state: 'unknown',
      completionMode: 'unknown',
      authoritativeRunEnded: false,
      finalAnswer: null,
    },
    feedback: [],
    coverage: {
      sampledEventCount: events.length,
      totalEventCount: events.length,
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
    totals: { traceCount: traceIds.length, totalCostUsd: 0, inputTokens: 0, outputTokens: 0 },
    metadata: { sourceTrajectoryId: task.source.trajectoryId },
  };
  return { trajectory, turnAnchorIds, resolveEventId };
}

function trajectoryEventKind(event: AtdEvent): ConversationTrajectoryEvent['kind'] {
  if (isRuntimeEvent(event)) return 'event';
  if (event.role === 'system' || event.role === 'user') return 'input_message';
  if (event.toolCalls.length > 0 || event.toolResults.length > 0 || isReasoningEvent(event))
    return 'span';
  return 'output_message';
}

function messageRole(event: AtdEvent): ConversationMessageRole | null {
  if (isRuntimeEvent(event) || event.toolCalls.length > 0 || event.toolResults.length > 0)
    return null;
  return event.role;
}

function genAiForAtdEvent(
  event: AtdEvent,
  callEvent: AtdEvent | null | undefined,
): ConversationGenAiSemantics {
  const genAi = emptyConversationGenAiSemantics();
  genAi.conversationId = event.transcriptId;
  const toolCall = event.toolCalls[0];
  const toolResult = event.toolResults[0];
  if (event.role === 'system' && !isRuntimeEvent(event)) {
    genAi.content.systemInstructions = [{ type: 'text', content: event.text }];
  } else if (event.role === 'user') {
    genAi.content.inputMessages = [{ role: 'user', content: event.text }];
  } else if (toolCall) {
    genAi.spanType = 'execute_tool';
    genAi.operationName = 'execute_tool';
    genAi.tool.name = toolCall.name;
    genAi.tool.callId = toolCall.id;
    genAi.tool.callArguments = toolCall.arguments;
  } else if (toolResult) {
    genAi.spanType = 'execute_tool';
    genAi.operationName = 'execute_tool';
    genAi.tool.name = callEvent?.toolCalls[0]?.name ?? event.participant;
    genAi.tool.callId = toolResult.id;
    genAi.tool.callResult = toolResult.result;
  } else if (isReasoningEvent(event)) {
    genAi.spanType = 'inference';
    genAi.operationName = 'chat';
  } else {
    genAi.content.outputMessages = [{ role: 'assistant', content: event.text }];
    if (!isGenericParticipant(event.participant)) genAi.agent.name = event.participant;
  }
  return genAi;
}

/**
 * A reasoning span is declared structurally by the ATD `reasoning` content
 * block kind. No prose heuristic is used: a `text` block that merely starts
 * with plan/ledger wording is still a text block.
 */
function isReasoningEvent(event: AtdEvent): boolean {
  return event.blocks.some((block) => block.type === 'reasoning');
}

function eventTitle(event: AtdEvent): string {
  const toolCall = event.toolCalls[0];
  if (toolCall) return toolCall.name;
  if (event.toolResults.length > 0) return `${event.participant} result`;
  if (isRuntimeEvent(event)) return 'runtime event';
  return `${event.participant} ${event.role}`;
}

function eventText(event: AtdEvent): string | null {
  if (event.text) return event.text;
  const toolCall = event.toolCalls[0];
  if (toolCall) return stringifyValue(toolCall.arguments);
  const toolResult = event.toolResults[0];
  if (toolResult) return toolResultText(toolResult.result);
  return null;
}

/**
 * Order events deterministically without claiming a cross-transcript timeline.
 *
 * ATD defines no global clock or inter-transcript ordering protocol. The `_N`
 * suffix that appears in some event ids is a per-source naming convention, not
 * a machine-readable timing handle, so this projection must NOT parse it to
 * re-interleave transcripts. It preserves only what the format actually
 * declares: within-transcript input order (`localIndex`) and the deterministic
 * container order in which transcript files are presented (`transcriptOrder`).
 * Any cross-transcript chronology is unknown and is not inferred.
 */
function compareAtdEvents(left: AtdEvent, right: AtdEvent): number {
  return (
    left.transcriptOrder - right.transcriptOrder ||
    left.localIndex - right.localIndex ||
    left.id.localeCompare(right.id)
  );
}

function isRuntimeEvent(event: AtdEvent): boolean {
  return stableId(event.participant) === 'runtime';
}

function traceIdFor(caseId: string, transcriptId: string): string {
  return `atd:${caseId}:${transcriptId}`;
}

function isAtdRole(value: string): value is AtdEvent['role'] {
  return value === 'system' || value === 'user' || value === 'assistant' || value === 'tool';
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} must be a string`);
  return value.trim();
}

/**
 * Normalize a tool call result into text. Some tools return a plain string;
 * others wrap a transcript in an `{ output }` / `{ result }` object. Unwrapping
 * keeps its newlines as real text instead of re-stringifying the object into a
 * JSON literal with escaped `\n`.
 */
function toolResultText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (isRecord(value)) {
    const nested = value.output ?? value.result ?? value.text ?? value.content;
    if (nested !== undefined) return stringifyValue(nested);
  }
  return stringifyValue(value);
}
