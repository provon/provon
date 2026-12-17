import {
  conversationTrajectoryEvidenceForActivity,
  type ConversationEvidenceQueryService,
} from '@provon/observability/conversation/evidence-query-service';
import type {
  ConversationTrajectoryEvent,
  ConversationTrajectoryEvidence,
} from '@provon/observability/conversation/trajectory';
import type { ToolCallConversation, ToolCallTranscriptEntry } from '@provon/guardrails/types';
import {
  MAX_MERGED_TRANSCRIPT_CHARS,
  MAX_MERGED_TRANSCRIPT_ENTRIES,
} from './incremental-conversation.js';
import type { ToolCallConversationHistoryReader } from './tool-call-pre-evaluation.js';

/**
 * Bounds mirror the frozen eval request parser: persisted spans may carry
 * whole tool outputs or arguments, while the guard window only accepts bounded
 * entries. The merge drops an entry that alone exceeds the character budget, so
 * trace-derived entries must be capped before reaching it.
 */
const MAX_MESSAGE_TEXT_CHARS = 4_000;
const MAX_TOOL_OUTPUT_TEXT_CHARS = 1_000;
const MAX_TOOL_ARGUMENTS_CHARS = 4_000;
const TRUNCATED_ARGUMENTS_MARKER = '[provon:truncated]';

/**
 * The neutral trajectory fact layer carries no user-message origin
 * (`root_user`/`parent_agent`/...): only an opaque `userId` and a
 * `messageSource` marker. Persisted user turns are therefore mapped as
 * `unknown`, which the guard renders as non-authoritative. Never promote a
 * trace-derived user entry to `root_user`; the request delta and
 * `retainedUserInstructions` carry the client-attested authority.
 */
const TRACE_USER_SOURCE = 'unknown' as const;

/**
 * Reads the durable trace-backed conversation window for an incremental eval.
 *
 * The trajectory evidence is span-derived and sampled for diagnostics, so the
 * mapped window is a best-effort recent context: gaps and window cuts set
 * `transcriptTruncated`. Every read failure degrades to `null` (delta-only)
 * instead of breaking the synchronous guard decision.
 */
export class TraceBackedToolCallHistoryReader implements ToolCallConversationHistoryReader {
  private readonly evidence: Pick<
    ConversationEvidenceQueryService,
    'conversationActivity' | 'conversationTrajectoryEvidence'
  >;

  constructor(
    evidence: Pick<
      ConversationEvidenceQueryService,
      'conversationActivity' | 'conversationTrajectoryEvidence'
    >,
  ) {
    this.evidence = evidence;
  }

  async read(projectId: string, conversationId: string): Promise<ToolCallConversation | null> {
    const normalizedProjectId = projectId.trim();
    const normalizedConversationId = conversationId.trim();
    if (!normalizedProjectId || !normalizedConversationId) return null;
    try {
      const activity = await this.evidence.conversationActivity(
        normalizedProjectId,
        normalizedConversationId,
      );
      if (!activity) return null;
      const trajectory = await conversationTrajectoryEvidenceForActivity(
        this.evidence,
        normalizedProjectId,
        activity,
      );
      if (!trajectory) return null;
      return trajectoryEvidenceToToolCallConversation(trajectory);
    } catch (error) {
      // Trace reads are supplementary context. The route merges whatever this
      // returns and must never fail the guard because the warehouse is slow or
      // unavailable; the client delta still drives the decision.
      console.error('[eval] trace-backed conversation history read failed', error);
      return null;
    }
  }
}

/**
 * Project one conversation trajectory into the guard transcript window.
 * Returns `null` when the trajectory contains no mappable transcript entries.
 */
export function trajectoryEvidenceToToolCallConversation(
  trajectory: ConversationTrajectoryEvidence,
): ToolCallConversation | null {
  const events = [...trajectory.events].sort(compareTrajectoryEvents);
  const entries: ToolCallTranscriptEntry[] = [];
  for (const event of events) {
    entries.push(...trajectoryEventToTranscriptEntries(event));
  }
  if (entries.length === 0) return null;

  const window = selectRecentWindow(entries);
  const coverageIncomplete = trajectory.coverage.omittedEventCount > 0;
  return {
    transcript: window.entries,
    // Retained instructions are a client-side curation; traces only contain
    // observed messages and must not invent retained authority.
    retainedUserInstructions: [],
    // The fact layer has no compaction signal; the request flag carries that.
    isCompacted: false,
    transcriptTruncated: window.dropped || coverageIncomplete,
  };
}

function trajectoryEventToTranscriptEntries(
  event: ConversationTrajectoryEvent,
): ToolCallTranscriptEntry[] {
  if (event.kind === 'input_message' || event.kind === 'output_message') {
    return messageEventToEntries(event);
  }
  return toolEventToEntries(event);
}

function messageEventToEntries(event: ConversationTrajectoryEvent): ToolCallTranscriptEntry[] {
  const text = event.content.text ?? contentBlocksText(event.content.blocks);
  if (!text || !text.trim()) return [];
  const role = event.content.role;

  if (role === 'user' || (role === null && event.kind === 'input_message')) {
    return [
      {
        kind: 'user',
        source: TRACE_USER_SOURCE,
        text: capTail(text, MAX_MESSAGE_TEXT_CHARS),
      },
    ];
  }
  if (role === 'assistant' || role === null) {
    return [{ kind: 'assistant', text: capTail(text, MAX_MESSAGE_TEXT_CHARS) }];
  }
  if (role === 'tool') {
    // Tool-role messages embed a result without the neutral event exposing a
    // reliable call id. The guard requires one on `tool_output`; dedicated
    // execute_tool spans (the Provon ingestion path) carry the structured id
    // and are mapped by {@link toolEventToEntries}. Skip the unpaired shape
    // rather than fabricate an identity that cannot match its call.
    return [];
  }
  // System instructions have no transcript entry; they constrain but never
  // authorize and are supplied separately as project instructions.
  return [];
}

function toolEventToEntries(event: ConversationTrajectoryEvent): ToolCallTranscriptEntry[] {
  const tool = event.genAi.tool;
  const hasToolSemantics =
    tool.name !== null ||
    tool.callId !== null ||
    tool.callArguments !== null ||
    tool.callResult !== null ||
    event.genAi.spanType === 'execute_tool' ||
    event.genAi.operationName === 'execute_tool';
  if (!hasToolSemantics) return [];

  const name = tool.name?.trim() || event.title;
  // A missing observed call id still needs a stable identity for the guard
  // shape and merge de-duplication. The prefix marks it as server-derived so
  // it can never be mistaken for the agent's own call id.
  const callId = tool.callId?.trim() || `trace:${event.id}`;
  const isError = event.status === 'error' || event.genAi.errorType !== null;
  const hasArguments = tool.callArguments !== null && tool.callArguments !== undefined;
  const hasResult = tool.callResult !== null && tool.callResult !== undefined;

  const entries: ToolCallTranscriptEntry[] = [];
  if (hasArguments) {
    entries.push({
      kind: 'tool_call',
      callId,
      name,
      arguments: boundedArguments(tool.callArguments),
    });
  } else if (!hasResult) {
    // An execute_tool observation without captured arguments still records
    // that the call happened; the pending action supplies the authoritative
    // arguments for the decision.
    entries.push({ kind: 'tool_call', callId, name });
  }

  if (hasResult) {
    const text = toolResultText(tool.callResult, event.content.text);
    if (text) {
      entries.push({
        kind: 'tool_output',
        callId,
        name,
        text: capHead(text, MAX_TOOL_OUTPUT_TEXT_CHARS),
        ...(isError ? { isError: true } : {}),
      });
    }
  }
  return entries;
}

function boundedArguments(value: unknown): unknown {
  let serialized: string;
  try {
    serialized = JSON.stringify(value) ?? '';
  } catch {
    return value;
  }
  if (serialized.length <= MAX_TOOL_ARGUMENTS_CHARS) return value;
  return TRUNCATED_ARGUMENTS_MARKER;
}

function toolResultText(value: unknown, fallback: string | null): string {
  if (typeof value === 'string') return value;
  if (value !== null && value !== undefined) {
    try {
      const serialized = JSON.stringify(value);
      if (serialized) return serialized;
    } catch {
      // Fall through to the event text.
    }
  }
  return fallback ?? '';
}

function capTail(text: string, max: number): string {
  return text.length <= max ? text : text.slice(text.length - max);
}

function capHead(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max);
}

function contentBlocksText(
  blocks: ReadonlyArray<{ type: string; content: unknown }>,
): string | null {
  const text = blocks
    .map((block) => (typeof block.content === 'string' ? block.content : null))
    .filter((value): value is string => Boolean(value))
    .join('\n');
  return text.trim() ? text : null;
}

/**
 * Drops the oldest entries until the bounded window fits the same entry count
 * and character budget the incremental merge uses, keeping newest entries.
 */
function selectRecentWindow(entries: readonly ToolCallTranscriptEntry[]): {
  entries: ToolCallTranscriptEntry[];
  dropped: boolean;
} {
  const kept: ToolCallTranscriptEntry[] = [];
  let total = 0;
  let dropped = false;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    const size = transcriptEntryTextLength(entry);
    if (
      kept.length >= MAX_MERGED_TRANSCRIPT_ENTRIES ||
      total + size > MAX_MERGED_TRANSCRIPT_CHARS
    ) {
      dropped = true;
      continue;
    }
    total += size;
    kept.unshift(entry);
  }
  return { entries: kept, dropped };
}

function transcriptEntryTextLength(entry: ToolCallTranscriptEntry): number {
  if (entry.kind === 'user' || entry.kind === 'assistant' || entry.kind === 'tool_output') {
    return entry.text.length;
  }
  try {
    return JSON.stringify(entry.arguments ?? null).length;
  } catch {
    return 0;
  }
}

function compareTrajectoryEvents(
  left: ConversationTrajectoryEvent,
  right: ConversationTrajectoryEvent,
): number {
  return (
    left.sequence - right.sequence ||
    trajectoryEventKindRank(left.kind) - trajectoryEventKindRank(right.kind) ||
    left.id.localeCompare(right.id)
  );
}

function trajectoryEventKindRank(kind: ConversationTrajectoryEvent['kind']): number {
  switch (kind) {
    case 'input_message':
      return 0;
    case 'span':
      return 1;
    case 'output_message':
      return 2;
    case 'event':
      return 3;
  }
}
