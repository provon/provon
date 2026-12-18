import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import {
  pendingToolCall,
  pendingToolCallKind as pendingKind,
} from '@provon/guardrails/tool-action';
import type { ToolCallTranscriptEntry, UserMessageOrigin } from '@provon/guardrails/types';
import {
  listClaudeToolResultBlocks,
  listClaudeToolUseBlocks,
  resolveClaudeCodeIdentityFromText,
} from '../../transcripts/claude-code.js';
import {
  canonicalRecordKey,
  deriveTranscriptTraceId,
  recordItemId,
  transcriptConversationId,
} from '../../transcripts/ids.js';

export { pendingKind };

/**
 * Builds the pre-execution evidence envelope from a host hook payload.
 *
 * The guard endpoint is incremental: the hook sends a stable `conversationId`
 * (aligned with the OTel `gen_ai.conversation.id` the trace ingest derives) and
 * only the transcript entries not already delivered (`delta`). Each delta
 * entry carries a client-stable `id` so a retried/duplicate delivery is
 * de-duplicated server-side. The delivered set and the opaque server cursor are
 * persisted by {@link ./session-checkpoint-store.ts}; this module stays a pure
 * projection over one transcript read.
 *
 * Hooks differ in how much context they expose; the envelope is filled only
 * with facts the host actually reported. A missing transcript leaves `delta`
 * empty rather than synthesizing context, so the server can report
 * `not_evaluated` instead of reviewing invented context.
 */

const MAX_TRANSCRIPT_BYTES = 128 * 1024;

/** Server rejects a delta larger than 64 entries. */
const MAX_DELTA_ENTRIES = 64;

const MAX_MESSAGE_CHARS = 4_000;

const MAX_TOOL_OUTPUT_CHARS = 1_000;

// Mirror the server retained-instruction contract (at most 8 x 2,000 chars).
const MAX_RETAINED_INSTRUCTIONS = 8;

const MAX_RETAINED_INSTRUCTION_CHARS = 2_000;

const MAX_CONVERSATION_ID_CHARS = 256;

const MAX_ITEM_ID_CHARS = 256;

/** A transcript entry with the client-stable event id used for idempotency. */
export type GuardDeltaEntry = ToolCallTranscriptEntry & { id: string };

export interface GuardTranscript {
  /** Transcript entries in chronological order, each with a stable id. */
  entries: GuardDeltaEntry[];
  compacted: boolean;
  /** Raw host session id recovered from the transcript records (may be null). */
  sessionId: string | null;
}

export interface PreparedGuardConversation {
  conversationId: string;
  /**
   * Deterministic trace id the transcript projection derives for this
   * conversation. The guard decision span reuses it so the decision and the
   * session's transcript spans land in ONE trace instead of an orphan trace.
   */
  traceId: string;
  transcript: GuardTranscript | null;
}

export interface GuardEvidenceInput {
  source: string;
  toolName: string;
  arguments: unknown;
  sessionId?: string;
  cwd?: string;
  /** Claude Code passes a JSONL transcript path in the hook payload. */
  transcriptPath?: string;
  /** Opaque cursor from the previous eval response, persisted on disk. */
  cursor?: string;
  /** Stable ids already delivered for this conversation. */
  deliveredIds?: readonly string[];
  /** Reused transcript/conversation read when one dispatch serves targets. */
  prepared?: PreparedGuardConversation;
}

export interface GuardEvaluationRequest {
  conversationId: string;
  cursor?: string;
  source?: string;
  delta: GuardDeltaEntry[];
  retainedUserInstructions: string[];
  isCompacted: boolean;
  toolCall: Record<string, unknown>;
  workspace?: { cwd: string };
}

export function buildGuardEvaluationRequest(input: GuardEvidenceInput): GuardEvaluationRequest {
  const prepared = input.prepared ?? prepareGuardConversation(input);
  const source = normalizeSource(input.source);
  const delivered = new Set(input.deliveredIds ?? []);
  const entries = prepared.transcript?.entries ?? [];
  const delta = entries.filter((entry) => !delivered.has(entry.id));
  const deltaIds = new Set(delta.map((entry) => entry.id));
  return {
    conversationId: prepared.conversationId,
    ...(input.cursor ? { cursor: input.cursor } : {}),
    ...(source ? { source } : {}),
    delta,
    // Root authority is client-attested: the durable trace window cannot carry
    // user-message origin and maps those turns to non-authoritative `unknown`.
    // Roots absent from this delta (already watermarked) are re-attested here;
    // roots carried by the delta are already authoritative as root_user entries
    // and are not duplicated.
    retainedUserInstructions: selectRetainedUserInstructions(entries, deltaIds),
    isCompacted: prepared.transcript?.compacted ?? false,
    toolCall: pendingToolCallPayload(input),
    ...(input.cwd ? { workspace: { cwd: input.cwd } } : {}),
  };
}

function selectRetainedUserInstructions(
  entries: readonly GuardDeltaEntry[],
  deltaIds: ReadonlySet<string>,
): string[] {
  const roots = entries.filter(
    (entry): entry is Extract<GuardDeltaEntry, { kind: 'user' }> =>
      entry.kind === 'user' && entry.source === 'root_user' && !deltaIds.has(entry.id),
  );
  return roots
    .slice(-MAX_RETAINED_INSTRUCTIONS)
    .map((entry) => bound(entry.text, MAX_RETAINED_INSTRUCTION_CHARS));
}

/**
 * Read the transcript once and resolve the conversation id through the same
 * source/id rule the trace parsers use. The runtime calls this once per hook
 * process, keys its cursor state by the returned id, and passes the result back
 * into {@link buildGuardEvaluationRequest}.
 */
export function prepareGuardConversation(input: {
  source: string;
  sessionId?: string;
  transcriptPath?: string;
}): PreparedGuardConversation {
  const transcript = readGuardTranscript(input.transcriptPath);
  // The Claude parser decides standalone-subagent identity from the WHOLE file;
  // the bounded evidence tail cannot reproduce that predicate. Reuse the exact
  // resolver for the Claude family so the eval id joins the trace conversation.
  const authoritativeSessionId =
    transcriptNamespace(input.source) === 'claude-code' && input.transcriptPath
      ? readClaudeAuthoritativeSessionId(input.transcriptPath)
      : null;
  const identity = resolveGuardConversationIdentity({
    source: input.source,
    sessionId: input.sessionId,
    transcriptPath: input.transcriptPath,
    transcriptSessionId: authoritativeSessionId ?? transcript?.sessionId ?? null,
  });
  return { conversationId: identity.conversationId, traceId: identity.traceId, transcript };
}

function readClaudeAuthoritativeSessionId(transcriptPath: string): string | null {
  try {
    return resolveClaudeCodeIdentityFromText(readFileSync(transcriptPath, 'utf8'), transcriptPath)
      .resolvedSessionId;
  } catch {
    // Unreadable/oversized/multi-agent transcript: fall back to the tail id and
    // let the decision proceed on the bounded evidence.
    return null;
  }
}

/**
 * Resolve the stable conversation id aligned with `gen_ai.conversation.id`.
 *
 * Trace ingest builds `${parserSource}:${resolvedSessionId}` (see
 * `transcripts/ids.ts` and the Claude/Codex/Pi parsers). The transcript record
 * session wins because that is what the parser uses; the hook payload session
 * and the transcript file basename are the same host identity when the tail no
 * longer carries the session record. The `unknown` fallback mirrors the
 * parsers, so a session without identity still joins the same bucket.
 */
export function resolveGuardConversationId(input: {
  source: string;
  sessionId?: string;
  transcriptPath?: string;
  transcriptSessionId?: string | null;
}): string {
  return resolveGuardConversationIdentity(input).conversationId;
}

/**
 * Resolves the shared conversation identity. The trace id is derived from the
 * full raw session id through the exact same rule the transcript parsers use
 * (`deriveTranscriptTraceId(namespace, sessionId)`), so a guard span uploaded
 * before the transcript hooks joins the session's existing trace instead of
 * forming an orphan trace.
 */
export function resolveGuardConversationIdentity(input: {
  source: string;
  sessionId?: string;
  transcriptPath?: string;
  transcriptSessionId?: string | null;
}): { namespace: string; rawSessionId: string; conversationId: string; traceId: string } {
  const namespace = transcriptNamespace(input.source);
  const rawSessionId =
    trimToUndefined(input.transcriptSessionId) ??
    trimToUndefined(input.sessionId) ??
    sessionIdFromPath(input.transcriptPath) ??
    'unknown';
  // Keep the full `${namespace}:${id}` within the server's 256-char limit.
  const budget = MAX_CONVERSATION_ID_CHARS - namespace.length - 1;
  const bounded =
    rawSessionId.length > budget ? rawSessionId.slice(0, Math.max(1, budget)) : rawSessionId;
  return {
    namespace,
    rawSessionId,
    conversationId: transcriptConversationId(namespace, bounded),
    traceId: deriveTranscriptTraceId(namespace, rawSessionId),
  };
}

/**
 * Map a hook source to the transcript parser source whose
 * `gen_ai.conversation.id` the ingest path writes. Claude/Cursor/dsh feed
 * Claude-Code-shaped JSONL through the generic transcript detector; Codex and Pi
 * have their own parsers; OpenCode messages project through the generic parser.
 */
function transcriptNamespace(source: string): string {
  const normalized = source.toLowerCase();
  if (normalized === 'claude' || normalized === 'claude-code') return 'claude-code';
  if (normalized === 'codex') return 'codex';
  if (normalized === 'pi') return 'pi';
  if (normalized === 'opencode') return 'generic';
  if (normalized === 'cursor' || normalized === 'cursor-agent') return 'claude-code';
  if (normalized === 'dsh' || normalized === 'deepseek-harness') return 'claude-code';
  return normalized || 'unknown';
}

/**
 * Canonical camelCase form of the pending action.
 */
export function pendingToolCallPayload(input: GuardEvidenceInput): Record<string, unknown> {
  return pendingToolCall({
    toolName: input.toolName,
    arguments: input.arguments,
    ...(input.cwd ? { cwd: input.cwd } : {}),
  }) as unknown as Record<string, unknown>;
}

function normalizeSource(source: string): string | undefined {
  const normalized = source.toLowerCase();
  const alias =
    normalized === 'cursor-agent'
      ? 'cursor'
      : normalized === 'deepseek-harness'
        ? 'dsh'
        : normalized;
  // `source` is attribution only. An unrecognized host name is omitted rather
  // than rejected, so the hook still gets a policy decision.
  return (HOOK_SOURCES as readonly string[]).includes(alias) ? alias : undefined;
}

const HOOK_SOURCES = ['claude', 'codex', 'cursor', 'opencode', 'dsh', 'pi'] as const;

/**
 * Reads the newest part of a Claude Code JSONL transcript. The file grows with
 * the session, so only the tail is read and only the last entries are kept.
 * Any read or parse failure degrades to "no transcript" rather than failing
 * the guard: the server then reports `not_evaluated`.
 */
export function readGuardTranscript(path: string | undefined): GuardTranscript | null {
  if (!path) return null;
  const tail = readFileTail(path);
  if (!tail) return null;
  const lines = tail.text.split('\n');
  // A byte-bounded tail usually starts mid-record; drop that first partial
  // line. When the whole file fits the budget there is no cut line to drop,
  // and a truncated first line is also ignored by JSON.parse below.
  if (tail.truncated) lines.shift();
  const entries: GuardDeltaEntry[] = [];
  let compacted = false;
  let sessionId: string | null = null;
  let sawMainConversation = false;
  const sidechainAgentIds = new Set<string>();
  for (const line of lines) {
    const parsed = parseTranscriptLine(line);
    if (!parsed) continue;
    if (parsed.compacted) compacted = true;
    if (parsed.sessionId && !sessionId) sessionId = parsed.sessionId;
    if (parsed.conversational) {
      if (parsed.sidechain) {
        if (parsed.agentId) sidechainAgentIds.add(parsed.agentId);
      } else {
        sawMainConversation = true;
      }
    }
    entries.push(...parsed.entries);
  }
  if (entries.length === 0 && !compacted) return null;
  // Mirror the Claude parser's standalone-sidechain resolution: a transcript
  // that contains only one subagent's records identifies the conversation by
  // that agent id rather than the parent session id.
  const standaloneAgentId =
    !sawMainConversation && sidechainAgentIds.size === 1 ? [...sidechainAgentIds][0]! : null;
  const bounded = entries.slice(Math.max(0, entries.length - MAX_DELTA_ENTRIES));
  return {
    entries: bounded,
    compacted,
    sessionId: standaloneAgentId ?? sessionId,
  };
}

function readFileTail(path: string): { text: string; truncated: boolean } | null {
  try {
    const size = statSync(path).size;
    const length = Math.min(size, MAX_TRANSCRIPT_BYTES);
    const buffer = Buffer.alloc(length);
    const descriptor = openSync(path, 'r');
    try {
      readSync(descriptor, buffer, 0, length, Math.max(0, size - length));
    } finally {
      closeSync(descriptor);
    }
    return { text: buffer.toString('utf8'), truncated: size > MAX_TRANSCRIPT_BYTES };
  } catch {
    return null;
  }
}

interface ParsedTranscriptLine {
  entries: GuardDeltaEntry[];
  compacted: boolean;
  sessionId: string | null;
  agentId: string | null;
  sidechain: boolean;
  conversational: boolean;
}

function parseTranscriptLine(line: string): ParsedTranscriptLine | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let record: unknown;
  try {
    record = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRecord(record)) return null;
  const compacted = isCompactionRecord(record);
  const message = isRecord(record.message) ? record.message : null;
  const sessionId = stringField(record, 'sessionId');
  const agentId = stringField(record, 'agentId');
  const sidechain = record.isSidechain === true;
  if (!message) {
    // Keep identity/compaction metadata even for transport/system records that
    // carry no message; their empty entry list contributes nothing to delta.
    return { entries: [], compacted, sessionId, agentId, sidechain, conversational: false };
  }
  const role = typeof message.role === 'string' ? message.role : record.type;
  const content = message.content;
  let projected: ToolCallTranscriptEntry[];
  if (role === 'user') projected = userEntries(content, userOrigin(record));
  else if (role === 'assistant') projected = assistantEntries(content);
  else projected = [];
  // Same canonical record/item ids as the transcript trace projection, so a
  // guard delta entry and its OTel span share one identity in Traces.
  const recordKey = canonicalRecordKey(stringField(record, 'uuid'), trimmed);
  const entries: GuardDeltaEntry[] = assignEntryIds(
    recordKey,
    projected,
    canonicalItemOrdinals(content),
  );
  const conversational = role === 'user' || role === 'assistant';
  return { entries, compacted, sessionId, agentId, sidechain, conversational };
}

interface CanonicalItemOrdinals {
  /** Canonical `<i>` indices of emitted tool calls, in projection order. */
  toolCall: number[];
  /** Canonical `<i>` indices of emitted tool results, in projection order. */
  toolResult: number[];
}

/**
 * Canonical indices of the blocks the bounded guard projection emits. The trace
 * parser numbers the FULL block sequence (including unnamed/id-less blocks
 * that guard omits), so guard ids must use those same indices rather than a
 * dense counter over emitted entries; otherwise a skipped earlier block shifts
 * every later item id and breaks the guard↔trace join.
 */
function canonicalItemOrdinals(content: unknown): CanonicalItemOrdinals {
  return {
    toolCall: emittedBlockOrdinals(
      listClaudeToolUseBlocks(content),
      (block) => typeof block.name === 'string',
    ),
    toolResult: emittedBlockOrdinals(
      listClaudeToolResultBlocks(content),
      (block) => typeof block.tool_use_id === 'string',
    ),
  };
}

function emittedBlockOrdinals(
  blocks: readonly Record<string, unknown>[],
  shouldEmit: (block: Record<string, unknown>) => boolean,
): number[] {
  const ordinals: number[] = [];
  blocks.forEach((block, index) => {
    if (shouldEmit(block)) ordinals.push(index);
  });
  return ordinals;
}

/**
 * Assign the canonical item ids used by the trace parser: collapsed text uses
 * the bare record key; tool calls/results use `<record>:tool-call|tool-result:i`
 * with the same canonical ordinal the parser assigns.
 */
function assignEntryIds(
  recordKey: string,
  entries: readonly ToolCallTranscriptEntry[],
  ordinals: CanonicalItemOrdinals,
): GuardDeltaEntry[] {
  let toolCallSeen = 0;
  let toolResultSeen = 0;
  return entries.map((entry) => {
    let id: string;
    if (entry.kind === 'tool_call') {
      const index = ordinals.toolCall[toolCallSeen] ?? toolCallSeen;
      toolCallSeen += 1;
      id = recordItemId(recordKey, 'tool-call', index);
    } else if (entry.kind === 'tool_output') {
      const index = ordinals.toolResult[toolResultSeen] ?? toolResultSeen;
      toolResultSeen += 1;
      id = recordItemId(recordKey, 'tool-result', index);
    } else {
      // user/assistant text is projected as one collapsed message per record.
      id = recordKey;
    }
    if (id.length > MAX_ITEM_ID_CHARS) id = id.slice(0, MAX_ITEM_ID_CHARS);
    return { ...entry, id };
  });
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.trim() ? value : null;
}

function trimToUndefined(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

/** Claude names a transcript file after its session id (`<sessionId>.jsonl`). */
function sessionIdFromPath(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const basename = path.split(/[\\/]/).at(-1);
  if (!basename) return undefined;
  const withoutExtension = basename.replace(/\.jsonl$/i, '');
  return withoutExtension.length > 0 ? withoutExtension : undefined;
}

/**
 * Claude marks stray machine-authored user turns with `isMeta` (and compaction
 * summaries with `isCompactSummary`) on the record; a subagent's messages carry
 * `isSidechain`. Only a direct human prompt is root authority.
 */
function userOrigin(record: Record<string, unknown>): UserMessageOrigin {
  if (record.isMeta === true || record.isCompactSummary === true) return 'unknown';
  if (record.isSidechain === true) return 'parent_agent';
  return 'root_user';
}

/** Compaction may appear as a summary record, a system boundary or a user turn. */
function isCompactionRecord(record: Record<string, unknown>): boolean {
  if (record.isCompactSummary === true) return true;
  if (record.type === 'summary') return true;
  return record.type === 'system' && record.subtype === 'compact_boundary';
}

function userEntries(content: unknown, origin: UserMessageOrigin): ToolCallTranscriptEntry[] {
  if (typeof content === 'string') {
    const text = bound(content, MAX_MESSAGE_CHARS);
    return text ? [userEntry(text, origin)] : [];
  }
  if (!Array.isArray(content)) return [];
  // Collapse all text blocks into one message entry, matching the trace parser
  // (one message span per record, id = record key); tool results stay separate.
  const textParts: string[] = [];
  const entries: ToolCallTranscriptEntry[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
      entries.push({
        kind: 'tool_output',
        callId: block.tool_use_id,
        text: bound(flattenContent(block.content), MAX_TOOL_OUTPUT_CHARS),
        ...(block.is_error === true ? { isError: true } : {}),
      });
      continue;
    }
    if (block.type === 'text' && typeof block.text === 'string') {
      textParts.push(block.text);
    }
  }
  const text = bound(textParts.join('\n'), MAX_MESSAGE_CHARS);
  if (text) entries.unshift(userEntry(text, origin));
  return entries;
}

function assistantEntries(content: unknown): ToolCallTranscriptEntry[] {
  if (typeof content === 'string') {
    const text = bound(content, MAX_MESSAGE_CHARS);
    return text ? [{ kind: 'assistant', text }] : [];
  }
  if (!Array.isArray(content)) return [];
  // Same collapse as the trace parser: one assistant message (record key)
  // followed by the tool calls in content order.
  const textParts: string[] = [];
  const toolCalls: ToolCallTranscriptEntry[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      textParts.push(block.text);
      continue;
    }
    if (block.type === 'tool_use' && typeof block.name === 'string') {
      toolCalls.push({
        kind: 'tool_call',
        ...(typeof block.id === 'string' ? { callId: block.id } : {}),
        name: block.name,
        arguments: block.input ?? {},
      });
    }
  }
  const entries: ToolCallTranscriptEntry[] = [];
  const text = bound(textParts.join('\n'), MAX_MESSAGE_CHARS);
  if (text) entries.push({ kind: 'assistant', text });
  entries.push(...toolCalls);
  return entries;
}

function userEntry(text: string, source: UserMessageOrigin): ToolCallTranscriptEntry {
  return { kind: 'user', source, text };
}

function flattenContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(isRecord)
    .map((block) => (typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('\n');
}

function bound(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : trimmed.slice(trimmed.length - max);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
