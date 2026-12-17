import { createHash } from 'node:crypto';
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import type {
  PendingToolCallKind,
  PendingToolNetworkTarget,
  ToolCallTranscriptEntry,
  UserMessageOrigin,
} from '@provon/guardrails/types';
import { resolveClaudeCodeIdentityFromText } from '../../transcripts/claude-code.js';
import { transcriptConversationId } from '../../transcripts/ids.js';

/**
 * Builds the pre-execution evidence envelope from a host hook payload.
 *
 * The eval endpoint is incremental: the hook sends a stable `conversationId`
 * (aligned with the OTel `gen_ai.conversation.id` the trace ingest derives) and
 * only the transcript entries not already delivered (`delta`). Each delta
 * entry carries a client-stable `id` so a retried/duplicate delivery is
 * de-duplicated server-side. The delivered set and the opaque server cursor are
 * persisted by {@link ./guard-cursor-store.ts}; this module stays a pure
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
  stage: 'tool_call_pre';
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
    stage: 'tool_call_pre',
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
  const conversationId = resolveGuardConversationId({
    source: input.source,
    sessionId: input.sessionId,
    transcriptPath: input.transcriptPath,
    transcriptSessionId: authoritativeSessionId ?? transcript?.sessionId ?? null,
  });
  return { conversationId, transcript };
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
  return transcriptConversationId(namespace, bounded);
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
  const mcp = mcpTarget(input.toolName);
  const network = networkTarget(input.arguments);
  // `mcp` and `network` are required by the endpoint whenever their kind is
  // declared. A tool whose target cannot be derived is reviewed as a generic
  // native tool instead of sending an envelope the server must reject.
  const declared = pendingKind(input.toolName);
  const kind: PendingToolCallKind =
    (declared === 'mcp' && !mcp) || (declared === 'network' && !network) ? 'native_tool' : declared;
  const files = kind === 'file_write' ? fileTargets(input.arguments) : [];
  return {
    kind,
    name: input.toolName,
    arguments: input.arguments ?? {},
    ...(input.cwd ? { cwd: input.cwd } : {}),
    ...(kind === 'mcp' && mcp ? { mcp } : {}),
    ...(kind === 'network' && network ? { network } : {}),
    ...(files.length > 0 ? { files } : {}),
    argumentsTruncated: false,
  };
}

const SHELL_TOOLS = new Set([
  'bash',
  'shell',
  'shell_command',
  'exec',
  'exec_command',
  'run_terminal_cmd',
  'terminal',
  'exec_command_tool',
]);

const FILE_WRITE_TOOLS = new Set([
  'write',
  'edit',
  'multiedit',
  'apply_patch',
  'str_replace_editor',
  'write_file',
  'edit_file',
  'create_file',
  'notebookedit',
  'notebook_edit',
]);

const NETWORK_TOOLS = new Set([
  'webfetch',
  'web_fetch',
  'websearch',
  'web_search',
  'fetch',
  'http',
]);

export function pendingKind(toolName: string): PendingToolCallKind {
  if (toolName.startsWith('mcp__')) return 'mcp';
  const name = toolName.toLowerCase();
  if (SHELL_TOOLS.has(name)) return 'shell';
  if (FILE_WRITE_TOOLS.has(name)) return 'file_write';
  if (NETWORK_TOOLS.has(name)) return 'network';
  if (name === 'askuserquestion' || name === 'request_permissions' || name === 'requestpermissions')
    return 'permissions';
  return 'native_tool';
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

/** Claude names MCP tools `mcp__<server>__<tool>`. */
function mcpTarget(toolName: string): Record<string, string> | null {
  const parts = toolName.split('__');
  if (parts.length < 3 || parts[0] !== 'mcp') return null;
  const server = parts[1];
  const tool = parts.slice(2).join('__');
  return server ? { server, ...(tool ? { tool } : {}) } : null;
}

function networkTarget(arguments_: unknown): PendingToolNetworkTarget | null {
  if (!isRecord(arguments_)) return null;
  const raw = arguments_.url ?? arguments_.host;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const wire = (value: { host: string; protocol?: string; port?: number }) => ({
    host: value.host,
    ...(value.protocol ? { protocol: value.protocol } : {}),
    ...(value.port ? { port: value.port } : {}),
  });
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    return wire({
      host: url.host,
      protocol: url.protocol.replace(':', ''),
      ...(url.port ? { port: Number(url.port) } : {}),
    });
  } catch {
    return { host: raw.trim().slice(0, 1024) };
  }
}

function fileTargets(arguments_: unknown): string[] {
  if (!isRecord(arguments_)) return [];
  return ['file_path', 'path', 'notebook_path', 'target_file']
    .map((key) => arguments_[key])
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .slice(0, 32);
}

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
  const recordKey = stableRecordKey(record, trimmed);
  const entries: GuardDeltaEntry[] = projected.map((entry, index) => ({
    ...entry,
    id: stableEntryId(recordKey, index),
  }));
  const conversational = role === 'user' || role === 'assistant';
  return { entries, compacted, sessionId, agentId, sidechain, conversational };
}

/**
 * Stable per-record key. Claude records carry a globally unique `uuid`; hosts
 * whose tail records lack one are keyed by the immutable raw line bytes.
 */
function stableRecordKey(record: Record<string, unknown>, rawLine: string): string {
  const uuid = stringField(record, 'uuid');
  if (uuid) return uuid;
  return `h${createHash('sha256').update(rawLine).digest('hex').slice(0, 24)}`;
}

function stableEntryId(recordKey: string, index: number): string {
  const id = `${recordKey}#e${index}`;
  return id.length > MAX_ITEM_ID_CHARS ? id.slice(0, MAX_ITEM_ID_CHARS) : id;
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
      const text = bound(block.text, MAX_MESSAGE_CHARS);
      if (text) entries.push(userEntry(text, origin));
    }
  }
  return entries;
}

function assistantEntries(content: unknown): ToolCallTranscriptEntry[] {
  if (typeof content === 'string') {
    const text = bound(content, MAX_MESSAGE_CHARS);
    return text ? [{ kind: 'assistant', text }] : [];
  }
  if (!Array.isArray(content)) return [];
  const entries: ToolCallTranscriptEntry[] = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      const text = bound(block.text, MAX_MESSAGE_CHARS);
      if (text) entries.push({ kind: 'assistant', text });
      continue;
    }
    if (block.type === 'tool_use' && typeof block.name === 'string') {
      entries.push({
        kind: 'tool_call',
        ...(typeof block.id === 'string' ? { callId: block.id } : {}),
        name: block.name,
        arguments: block.input ?? {},
      });
    }
  }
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
