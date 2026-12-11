import { closeSync, openSync, readSync, statSync } from 'node:fs';
import type {
  PendingToolCallKind,
  PendingToolNetworkTarget,
  ToolCallTranscriptEntry,
  UserMessageOrigin,
} from '@provon/guardrails/types';

/**
 * Builds the pre-execution evidence envelope from a host hook payload.
 *
 * Hooks differ in how much context they expose; the envelope is filled only
 * with facts the host actually reported. A missing transcript is left out
 * rather than synthesized, so the server can report `not_evaluated` instead of
 * reviewing invented context.
 */

const MAX_TRANSCRIPT_BYTES = 128 * 1024;

const MAX_TRANSCRIPT_ENTRIES = 32;

const MAX_MESSAGE_CHARS = 4_000;

const MAX_TOOL_OUTPUT_CHARS = 1_000;

export interface GuardEvidenceInput {
  source: string;
  toolName: string;
  arguments: unknown;
  sessionId?: string;
  cwd?: string;
  /** Claude Code passes a JSONL transcript path in the hook payload. */
  transcriptPath?: string;
}

export function buildGuardEvaluationRequest(input: GuardEvidenceInput): Record<string, unknown> {
  const conversation = readConversation(input.transcriptPath);
  const source = normalizeSource(input.source);
  return {
    stage: 'pre_tool_use',
    ...(source ? { source } : {}),
    ...(input.sessionId ? { session_id: input.sessionId } : {}),
    ...(conversation ? { conversation: wireConversation(conversation) } : {}),
    pending_tool_call: pendingToolCallPayload(input),
    ...(input.cwd ? { workspace: { cwd: input.cwd } } : {}),
  };
}

/**
 * Wire form of the conversation. Transcript entries are sent with the endpoint
 * contract's `snake_case` field names; the in-memory entries keep their domain
 * names so the reader stays separate from serialization.
 */
function wireConversation(conversation: ConversationEnvelope): Record<string, unknown> {
  return {
    transcript: conversation.transcript.map(wireTranscriptEntry),
    retained_user_instructions: conversation.retained_user_instructions,
    is_compacted: conversation.is_compacted,
    transcript_truncated: conversation.transcript_truncated,
  };
}

function wireTranscriptEntry(entry: ToolCallTranscriptEntry): Record<string, unknown> {
  if (entry.kind === 'user') {
    return { kind: 'user', source: entry.source, text: entry.text };
  }
  if (entry.kind === 'assistant') {
    return { kind: 'assistant', text: entry.text };
  }
  if (entry.kind === 'tool_call') {
    return {
      kind: 'tool_call',
      ...(entry.callId ? { call_id: entry.callId } : {}),
      name: entry.name,
      ...(entry.arguments !== undefined ? { arguments: entry.arguments } : {}),
    };
  }
  return {
    kind: 'tool_output',
    call_id: entry.callId,
    ...(entry.name ? { name: entry.name } : {}),
    text: entry.text,
    ...(entry.isError ? { is_error: true } : {}),
  };
}

/**
 * Wire form of the pending action. The hook builds `snake_case` explicitly:
 * this object is the endpoint contract, not an internal domain type.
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
    arguments_truncated: false,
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

type ConversationEnvelope = {
  transcript: ToolCallTranscriptEntry[];
  retained_user_instructions: string[];
  is_compacted: boolean;
  transcript_truncated: boolean;
};

/**
 * Reads the newest part of a Claude Code JSONL transcript. The file grows with
 * the session, so only the tail is read and only the last entries are kept.
 * Any read or parse failure degrades to "no conversation" rather than failing
 * the guard: the server then reports `not_evaluated`.
 */
export function readConversation(path: string | undefined): ConversationEnvelope | null {
  if (!path) return null;
  const tail = readFileTail(path);
  if (!tail) return null;
  const lines = tail.text.split('\n');
  // A byte-bounded tail usually starts mid-record; drop that first partial
  // line. When the whole file fits the budget there is no cut line to drop,
  // and a truncated first line is also ignored by JSON.parse below.
  if (tail.truncated) lines.shift();
  const entries: ToolCallTranscriptEntry[] = [];
  let compacted = false;
  for (const line of lines) {
    const parsed = parseTranscriptLine(line);
    if (!parsed) continue;
    if (parsed.compacted) compacted = true;
    entries.push(...parsed.entries);
  }
  if (entries.length === 0) return null;
  const bounded = entries.slice(Math.max(0, entries.length - MAX_TRANSCRIPT_ENTRIES));
  return {
    transcript: bounded,
    retained_user_instructions: [],
    // The compaction summary itself is never retained as an instruction, so the
    // reviewer treats a compacted session without root instructions as unknown.
    is_compacted: compacted,
    // Byte-tail loss and entry-cap loss both leave the reviewer with less than
    // the host recorded; either must force the incomplete-evidence ask path.
    transcript_truncated: tail.truncated || bounded.length !== entries.length,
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

type ParsedTranscriptLine = {
  entries: ToolCallTranscriptEntry[];
  compacted: boolean;
};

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
  if (!message) return compacted ? { entries: [], compacted: true } : null;
  const role = typeof message.role === 'string' ? message.role : record.type;
  const content = message.content;
  if (role === 'user') return { entries: userEntries(content, userOrigin(record)), compacted };
  if (role === 'assistant') return { entries: assistantEntries(content), compacted };
  return compacted ? { entries: [], compacted: true } : null;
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
