import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import {
  pendingToolCall,
  pendingToolCallKind as pendingKind,
} from '@provon/guardrails/tool-action';
import type { ToolCallTranscriptEntry, UserMessageOrigin } from '@provon/guardrails/types';
import { AGENT_CATALOG } from '@provon/agent-catalog';
import { cleanAntigravityUserText } from '../../transcripts/antigravity.js';
import {
  listClaudeToolResultBlocks,
  listClaudeToolUseBlocks,
  resolveClaudeCodeIdentityFromText,
} from '../../transcripts/claude-code.js';
import {
  isCopilotEventRecord,
  parseCopilotTranscript,
  readCopilotSessionIdFromText,
} from '../../transcripts/copilot.js';
import { parseCodexJsonlTranscript } from '../../transcripts/codex.js';
import { readDroidSessionIdFromText } from '../../transcripts/droid.js';
import { normalizeKimiRecord } from '../../transcripts/kimi.js';
import { isMinimaxTranscriptRecord, normalizeMinimaxRecord } from '../../transcripts/minimax.js';
import { detectAgentTranscriptFormat, hasTranscriptRecords } from '../../transcripts/parser.js';
import {
  isQwenTranscriptRecord,
  parseQwenTranscript,
  readQwenSessionIdFromText,
} from '../../transcripts/qwen.js';
import type { AgentTranscriptEvent } from '../../transcripts/transcript.js';
import {
  activeWorkbuddyRecordIndexes,
  isWorkbuddyTranscriptRecord,
  normalizeWorkbuddyRecord,
} from '../../transcripts/workbuddy.js';
import {
  canonicalRecordKey,
  deriveTranscriptTraceId,
  recordItemId,
  transcriptConversationId,
  transcriptSessionIdFromPath,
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
  const head = input.transcriptPath ? readTranscriptHead(input.transcriptPath) : null;
  const transcript = readGuardTranscript(input.transcriptPath);
  // Mirror the transcript detector's source attribution so the guard namespace
  // always matches the parser that projects the same file.
  const namespace = resolveGuardNamespace(input.source, input.transcriptPath, head);
  const authoritativeSessionId = readAuthoritativeGuardSessionId(
    namespace,
    input.transcriptPath,
    head,
  );
  const transcriptSessionId =
    namespace === 'workbuddy' ? null : (authoritativeSessionId ?? transcript?.sessionId ?? null);
  const identity = resolveGuardConversationIdentity({
    source: input.source,
    sessionId: input.sessionId,
    transcriptPath: input.transcriptPath,
    transcriptSessionId,
    namespace,
  });
  return { conversationId: identity.conversationId, traceId: identity.traceId, transcript };
}

function resolveGuardNamespace(
  source: string,
  transcriptPath: string | undefined,
  head: string | null,
): string {
  const fallback = transcriptNamespace(source);
  const normalized = source.toLowerCase();
  // These hosts hand the transcript pipeline an explicit sourceOverride.
  if (normalized === 'opencode' || normalized === 'trae' || normalized === 'hermes') {
    return fallback;
  }
  if (!transcriptPath || !head || !hasTranscriptRecords(head)) return fallback;
  return detectAgentTranscriptFormat({ text: head, filePath: transcriptPath }).source;
}

function readAuthoritativeGuardSessionId(
  namespace: string,
  transcriptPath: string | undefined,
  head: string | null,
): string | null {
  if (!transcriptPath) return null;
  if (namespace === 'claude-code') return readClaudeAuthoritativeSessionId(transcriptPath);
  if (namespace === 'droid') return head ? readDroidSessionIdFromText(head) : null;
  if (namespace === 'qwen') return head ? readQwenSessionIdFromText(head) : null;
  if (namespace === 'copilot') return head ? readCopilotSessionIdFromText(head) : null;
  if (namespace === 'cursor') {
    return (
      (head ? readTopLevelSessionId(head) : null) ??
      transcriptSessionIdFromPath('cursor', transcriptPath)
    );
  }
  if (namespace === 'workbuddy') return null;
  return head ? readTopLevelSessionId(head) : null;
}

function readTranscriptHead(transcriptPath: string, maxBytes = 256 * 1024): string | null {
  try {
    const size = statSync(transcriptPath).size;
    const length = Math.min(size, maxBytes);
    if (length <= 0) return '';
    const buffer = Buffer.alloc(length);
    const descriptor = openSync(transcriptPath, 'r');
    try {
      readSync(descriptor, buffer, 0, length, 0);
    } finally {
      closeSync(descriptor);
    }
    return buffer.toString('utf8');
  } catch {
    return null;
  }
}

function readTopLevelSessionId(text: string): string | null {
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const record = JSON.parse(line) as unknown;
      if (!isRecord(record)) continue;
      if (typeof record.sessionId === 'string' && record.sessionId.trim()) return record.sessionId;
    } catch {
      // Ignore partial/truncated sampled lines.
    }
  }
  return null;
}

function readClaudeAuthoritativeSessionId(transcriptPath: string): string | null {
  try {
    return resolveClaudeCodeIdentityFromText(readFileSync(transcriptPath, 'utf8'), transcriptPath)
      .recordSessionId;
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
  namespace?: string;
}): { namespace: string; rawSessionId: string; conversationId: string; traceId: string } {
  const namespace = input.namespace ?? transcriptNamespace(input.source);
  const rawSessionId =
    trimToUndefined(input.transcriptSessionId) ??
    trimToUndefined(input.sessionId) ??
    transcriptSessionIdFromPath(namespace, input.transcriptPath) ??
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
  if (normalized === 'codebuddy') return 'codebuddy';
  if (normalized === 'codex') return 'codex';
  if (normalized === 'copilot') return 'copilot';
  if (normalized === 'cursor' || normalized === 'cursor-agent') return 'cursor';
  if (normalized === 'droid') return 'droid';
  if (normalized === 'pi' || normalized === 'omp') return 'pi';
  if (normalized === 'qwen') return 'qwen';
  if (normalized === 'opencode') return 'generic';
  if (normalized === 'dsh' || normalized === 'deepseek-harness') return 'claude-code';
  if (normalized === 'qoder') return 'claude-code';
  if (normalized === 'antigravity') return 'antigravity';
  if (normalized === 'hermes') return 'hermes';
  if (normalized === 'kimi') return 'kimi';
  // ZCode's temporary transcripts are generic message snapshots; content
  // detection can still resolve Claude-shaped fixtures to `claude-code`.
  if (normalized === 'zcode') return 'generic';
  if (normalized === 'minimax') return 'minimax';
  if (normalized === 'trae') return 'trae';
  if (normalized === 'workbuddy') return 'workbuddy';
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

const HOOK_SOURCES: readonly string[] = AGENT_CATALOG.map((entry) => entry.source);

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
  const parsedLines: Array<{ line: string; record: Record<string, unknown> | null }> = lines.map(
    (line) => {
      const trimmed = line.trim();
      if (!trimmed) return { line: '', record: null };
      try {
        const record = JSON.parse(trimmed) as unknown;
        return { line: trimmed, record: isRecord(record) ? record : null };
      } catch {
        return { line: '', record: null };
      }
    },
  );
  const recordObjects = parsedLines
    .map((item) => item.record)
    .filter((record): record is Record<string, unknown> => record !== null);
  // Qwen and Copilot already own complete transcript parsers that produce the
  // canonical record keys, item ids and tool-call deduplication. Project their
  // events directly so guard delta entries share ids with the trace spans.
  const isQwen = recordObjects.some(isQwenTranscriptRecord);
  if (isQwen || recordObjects.some(isCopilotEventRecord)) {
    const parsed = isQwen
      ? parseQwenTranscript({ text: tail.text, filePath: path })
      : parseCopilotTranscript({ text: tail.text, filePath: path });
    return guardTranscriptFromEvents(parsed.events, parsed.sessionId);
  }
  if (recordObjects.some(isCodexTranscriptRecord)) {
    const parsed = parseCodexJsonlTranscript({ text: tail.text, filePath: path });
    return guardTranscriptFromEvents(parsed.events, parsed.sessionId);
  }
  const activeWorkbuddy = recordObjects.some(isWorkbuddyTranscriptRecord)
    ? new Set(activeWorkbuddyRecordIndexes(recordObjects))
    : null;
  let recordOrdinal = -1;
  for (const { line, record } of parsedLines) {
    if (!record) continue;
    recordOrdinal += 1;
    if (activeWorkbuddy && !activeWorkbuddy.has(recordOrdinal)) continue;
    const parsed = parseTranscriptRecord(record, line);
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

function isCodexTranscriptRecord(record: Record<string, unknown>): boolean {
  const type = record.type;
  return (
    type === 'session_meta' ||
    type === 'turn_context' ||
    type === 'response_item' ||
    type === 'event_msg'
  );
}

function guardTranscriptFromEvents(
  events: readonly AgentTranscriptEvent[],
  sessionId: string | null,
): GuardTranscript | null {
  const entries: GuardDeltaEntry[] = [];
  for (const event of events) {
    if (event.kind === 'message' && event.role === 'user' && event.text) {
      entries.push({
        id: event.id,
        kind: 'user',
        source: 'root_user',
        text: bound(event.text, MAX_MESSAGE_CHARS),
      });
    } else if (event.kind === 'message' && event.role === 'assistant' && event.text) {
      entries.push({
        id: event.id,
        kind: 'assistant',
        text: bound(event.text, MAX_MESSAGE_CHARS),
      });
    } else if (event.kind === 'tool_call' && event.toolName) {
      entries.push({
        id: event.id,
        kind: 'tool_call',
        ...(event.toolCallId ? { callId: event.toolCallId } : {}),
        name: event.toolName,
        arguments: event.toolArguments ?? {},
      });
    } else if (event.kind === 'tool_result') {
      entries.push({
        id: event.id,
        kind: 'tool_output',
        callId: event.toolCallId ?? '',
        ...(event.toolName ? { name: event.toolName } : {}),
        text: bound(event.text ?? '', MAX_TOOL_OUTPUT_CHARS),
        ...(event.status === 'error' ? { isError: true } : {}),
      });
    }
  }
  if (entries.length === 0) return null;
  return {
    entries: entries.slice(Math.max(0, entries.length - MAX_DELTA_ENTRIES)),
    compacted: false,
    sessionId,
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

function parseTranscriptRecord(
  record: Record<string, unknown>,
  trimmed: string,
): ParsedTranscriptLine | null {
  const antigravity = antigravityTranscriptLine(record, trimmed);
  if (antigravity) return antigravity;
  const kimi = kimiTranscriptLine(record, trimmed);
  if (kimi) return kimi;
  if (isMinimaxTranscriptRecord(record)) {
    const minimax = minimaxTranscriptLine(record, trimmed);
    if (minimax) return minimax;
  }
  if (isWorkbuddyTranscriptRecord(record)) {
    const workbuddy = workbuddyTranscriptLine(record, trimmed);
    if (workbuddy) return workbuddy;
  }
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
  const role =
    typeof message.role === 'string'
      ? message.role
      : typeof record.role === 'string'
        ? record.role
        : record.type;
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

/**
 * Antigravity transcript lines use `{ source, type, content, tool_calls }`
 * rather than Claude's `message` records. Map its user/planner records onto
 * the same guard delta entries (root user authority + assistant/tool context).
 */
function antigravityTranscriptLine(
  record: Record<string, unknown>,
  rawLine: string,
): ParsedTranscriptLine | null {
  const source = stringField(record, 'source');
  const type = stringField(record, 'type');
  const isUser = source === 'USER_EXPLICIT' || type === 'USER_INPUT';
  const isPlanner =
    source === 'MODEL' &&
    (type === 'PLANNER_RESPONSE' || type === null || type === undefined || type === '');
  if (!isUser && !isPlanner) return null;
  const contentValue = record.content;
  let text: string | null = null;
  if (typeof contentValue === 'string') {
    text = contentValue;
  } else if (isRecord(contentValue) && typeof contentValue.text === 'string') {
    text = contentValue.text;
  }
  const recordKey = canonicalRecordKey(
    stringField(record, 'uuid') ?? stringField(record, 'id'),
    rawLine,
  );
  const projected: ToolCallTranscriptEntry[] = [];
  if (isUser) {
    const cleaned = stripAntigravityMetadata(text);
    if (cleaned)
      projected.push({
        kind: 'user',
        source: 'root_user',
        text: bound(cleaned, MAX_MESSAGE_CHARS),
      });
  } else {
    if (text && text.trim()) {
      projected.push({ kind: 'assistant', text: bound(text, MAX_MESSAGE_CHARS) });
    }
    const toolCalls = record.tool_calls ?? record.toolCalls;
    if (Array.isArray(toolCalls)) {
      for (const call of toolCalls) {
        if (!isRecord(call)) continue;
        const name = stringField(call, 'name');
        if (!name) continue;
        const rawArgs = call.args ?? call.arguments ?? call.input;
        let args: unknown = rawArgs ?? {};
        if (typeof args === 'string') {
          try {
            args = JSON.parse(args) as unknown;
          } catch {
            /* keep the raw string */
          }
        }
        projected.push({
          kind: 'tool_call',
          ...(stringField(call, 'id') ? { callId: stringField(call, 'id')! } : {}),
          name,
          arguments: args,
        });
      }
    }
  }
  const entries = assignEntryIds(recordKey, projected, { toolCall: [], toolResult: [] });
  return {
    entries,
    compacted: false,
    sessionId: null,
    agentId: null,
    sidechain: false,
    conversational: isUser || isPlanner,
  };
}

/**
 * Kimi Code wire.jsonl records (`context.append_message` / loop events) map
 * onto the same delta ids their trace spans use, via the shared normalizer.
 */
function kimiTranscriptLine(
  record: Record<string, unknown>,
  rawLine: string,
): ParsedTranscriptLine | null {
  const normalized = normalizeKimiRecord(record, rawLine);
  if (!normalized) return null;
  const entries: GuardDeltaEntry[] = [];
  for (const entry of normalized.entries) {
    if (entry.kind === 'user') {
      entries.push({
        id: entry.id,
        kind: 'user',
        source: entry.source,
        text: bound(entry.text, MAX_MESSAGE_CHARS),
      });
    } else if (entry.kind === 'assistant') {
      entries.push({ id: entry.id, kind: 'assistant', text: bound(entry.text, MAX_MESSAGE_CHARS) });
    } else if (entry.kind === 'tool_call') {
      entries.push({
        id: entry.id,
        kind: 'tool_call',
        ...(entry.callId ? { callId: entry.callId } : {}),
        name: entry.name,
        arguments: entry.arguments,
      });
    } else if (entry.kind === 'tool_output') {
      entries.push({
        id: entry.id,
        kind: 'tool_output',
        callId: entry.callId,
        ...(entry.name ? { name: entry.name } : {}),
        text: bound(entry.text, MAX_TOOL_OUTPUT_CHARS),
        ...(entry.isError ? { isError: true } : {}),
      });
    }
  }
  if (entries.length === 0 && !normalized.compacted) return null;
  return {
    entries,
    compacted: normalized.compacted,
    sessionId: null,
    agentId: null,
    sidechain: false,
    conversational: entries.length > 0,
  };
}

/** MiniMax Code canonical messages.jsonl envelopes map onto guard delta entries. */
function minimaxTranscriptLine(
  record: Record<string, unknown>,
  rawLine: string,
): ParsedTranscriptLine | null {
  const normalized = normalizeMinimaxRecord(record, rawLine);
  if (!normalized) return null;
  const entries: GuardDeltaEntry[] = [];
  for (const entry of normalized.entries) {
    if (entry.kind === 'user') {
      entries.push({
        id: entry.id,
        kind: 'user',
        source: entry.source,
        text: bound(entry.text, MAX_MESSAGE_CHARS),
      });
    } else if (entry.kind === 'assistant') {
      entries.push({ id: entry.id, kind: 'assistant', text: bound(entry.text, MAX_MESSAGE_CHARS) });
    } else if (entry.kind === 'tool_call') {
      entries.push({
        id: entry.id,
        kind: 'tool_call',
        ...(entry.callId ? { callId: entry.callId } : {}),
        name: entry.name,
        arguments: entry.arguments,
      });
    } else if (entry.kind === 'tool_output') {
      entries.push({
        id: entry.id,
        kind: 'tool_output',
        callId: entry.callId,
        ...(entry.name ? { name: entry.name } : {}),
        text: bound(entry.text, MAX_TOOL_OUTPUT_CHARS),
        ...(entry.isError ? { isError: true } : {}),
      });
    }
  }
  if (entries.length === 0 && !normalized.compacted) return null;
  return {
    entries,
    compacted: normalized.compacted,
    sessionId: null,
    agentId: null,
    sidechain: false,
    conversational: entries.length > 0,
  };
}

/** WorkBuddy tree-record transcripts map onto guard delta entries. */
function workbuddyTranscriptLine(
  record: Record<string, unknown>,
  rawLine: string,
): ParsedTranscriptLine | null {
  const normalized = normalizeWorkbuddyRecord(record, rawLine);
  if (!normalized) return null;
  const entries: GuardDeltaEntry[] = [];
  for (const entry of normalized.entries) {
    if (entry.kind === 'user') {
      entries.push({
        id: entry.id,
        kind: 'user',
        source: entry.source,
        text: bound(entry.text, MAX_MESSAGE_CHARS),
      });
    } else if (entry.kind === 'assistant') {
      entries.push({ id: entry.id, kind: 'assistant', text: bound(entry.text, MAX_MESSAGE_CHARS) });
    } else if (entry.kind === 'tool_call') {
      entries.push({
        id: entry.id,
        kind: 'tool_call',
        ...(entry.callId ? { callId: entry.callId } : {}),
        name: entry.name,
        arguments: entry.arguments,
      });
    } else if (entry.kind === 'tool_output') {
      entries.push({
        id: entry.id,
        kind: 'tool_output',
        callId: entry.callId,
        ...(entry.name ? { name: entry.name } : {}),
        text: bound(entry.text, MAX_TOOL_OUTPUT_CHARS),
        ...(entry.isError ? { isError: true } : {}),
      });
    }
  }
  if (entries.length === 0 && !normalized.compacted) return null;
  return {
    entries,
    compacted: normalized.compacted,
    sessionId: null,
    agentId: null,
    sidechain: false,
    conversational: entries.length > 0,
  };
}

function stripAntigravityMetadata(text: string | null): string | null {
  return cleanAntigravityUserText(text);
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
