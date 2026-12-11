import { actionArgumentsTruncated } from '@provon/guardrails/agent-tool-evidence';
import {
  AGENT_HOOK_SOURCES,
  AGENT_ORIGINS,
  APPROVAL_POLICIES,
  NETWORK_POSTURES,
  PENDING_TOOL_CALL_KINDS,
  SANDBOX_MODES,
  USER_MESSAGE_ORIGINS,
  type AgentOrigin,
  type AgentToolEvidence,
  type ApprovalPolicy,
  type NetworkPosture,
  type PendingToolAction,
  type PendingToolCallKind,
  type SandboxMode,
  type ToolCallConversation,
  type ToolCallTranscriptEntry,
  type UserMessageOrigin,
} from '@provon/guardrails/types';

/**
 * Parses the agent-hook evaluation envelope.
 *
 * Structural violations are rejected; oversized evidence is bounded instead,
 * because a long-running session would otherwise be unguardable. Bounded
 * evidence sets the truncation flags the reviewer relies on, so a bounded
 * transcript can never be mistaken for a complete one.
 */

const MAX_TRANSCRIPT_ENTRIES = 32;

const MAX_TRANSCRIPT_CHARS = 12_000;

const MAX_MESSAGE_CHARS = 4_000;

const MAX_TOOL_OUTPUT_CHARS = 1_000;

const MAX_TOOL_CALL_ARGUMENT_CHARS = 4_000;

const MAX_RETAINED_INSTRUCTIONS = 8;

const MAX_RETAINED_INSTRUCTION_CHARS = 2_000;

const MAX_PROJECT_INSTRUCTIONS = 8;

const MAX_PROJECT_INSTRUCTION_CHARS = 8_000;

const MAX_PROJECT_INSTRUCTION_TOTAL_CHARS = 16_000;

const MAX_PATH_CHARS = 1_024;

const MAX_TOOL_NAME_CHARS = 256;

const MAX_CALL_ID_CHARS = 256;

const MAX_JUSTIFICATION_CHARS = 512;

const MAX_SESSION_ID_CHARS = 256;

const MAX_FILES = 32;

const MAX_DELEGATION_DEPTH = 8;

const MAX_AGENT_NAME_CHARS = 256;

export type GuardrailEvaluationParseError = {
  field?: string;
  message: string;
};

export type GuardrailEvaluationParseResult =
  | { ok: true; value: AgentToolEvidence }
  | { ok: false; error: GuardrailEvaluationParseError };

export function parseGuardrailEvaluationRequest(body: unknown): GuardrailEvaluationParseResult {
  if (!isRecord(body)) return invalid('request body must be a JSON object');
  if (body.stage !== 'pre_tool_use') return invalid('stage is required and must be pre_tool_use');

  const source = optionalEnum(body.source, AGENT_HOOK_SOURCES);
  if (source === false) return invalid('source is not a supported hook source');
  const sessionId = boundedString(body.session_id, MAX_SESSION_ID_CHARS);
  if (sessionId === null) return invalid('session_id must be a bounded string');

  const pending = parsePendingToolCall(body.pending_tool_call);
  if ('field' in pending) return { ok: false, error: pending };

  const conversation = parseConversation(body.conversation);
  if (conversation && 'field' in conversation) return { ok: false, error: conversation };

  const runtime = parseRuntime(body.runtime);
  if (runtime && 'field' in runtime) return { ok: false, error: runtime };

  const agent = parseAgent(body.agent);
  if (agent && 'field' in agent) return { ok: false, error: agent };

  const workspace = parseWorkspace(body.workspace);
  if (workspace && 'field' in workspace) return { ok: false, error: workspace };

  const projectInstructions = parseProjectInstructions(body.project_instructions);
  if ('field' in projectInstructions) return { ok: false, error: projectInstructions };

  return {
    ok: true,
    value: {
      ...(source ? { source } : {}),
      ...(sessionId ? { sessionId } : {}),
      conversation,
      // The action's working directory defaults to the workspace root.
      pendingToolCall:
        !pending.value.cwd && workspace ? { ...pending.value, cwd: workspace.cwd } : pending.value,
      runtime: runtime ?? { sandboxMode: 'unknown', approvalPolicy: 'unknown', network: 'unknown' },
      agent: agent ?? { origin: 'unknown', delegationDepth: 0 },
      workspace,
      projectInstructions: projectInstructions.value,
    },
  };
}

type FieldError = { field: string; message: string };

function parsePendingToolCall(value: unknown): { value: PendingToolAction } | FieldError {
  if (!isRecord(value)) return fieldError('pending_tool_call', 'pending_tool_call is required');
  const kind = value.kind;
  if (typeof kind !== 'string' || !PENDING_TOOL_CALL_KINDS.includes(kind as PendingToolCallKind))
    return fieldError(
      'pending_tool_call.kind',
      `pending_tool_call.kind must be one of ${PENDING_TOOL_CALL_KINDS.join(', ')}`,
    );
  const name = boundedString(value.name, MAX_TOOL_NAME_CHARS);
  if (!name)
    return fieldError(
      'pending_tool_call.name',
      'pending_tool_call.name is required and must be at most 256 characters',
    );
  const callId = boundedString(value.call_id, MAX_CALL_ID_CHARS);
  if (callId === null)
    return fieldError('pending_tool_call.call_id', 'call_id must be at most 256 characters');
  const cwd = boundedString(value.cwd, MAX_PATH_CHARS);
  if (cwd === null)
    return fieldError('pending_tool_call.cwd', 'cwd must be at most 1024 characters');
  const justification = boundedString(value.justification, MAX_JUSTIFICATION_CHARS);
  if (justification === null)
    return fieldError(
      'pending_tool_call.justification',
      'justification must be at most 512 characters',
    );

  const mcp = parseMcpTarget(value.mcp, kind as PendingToolCallKind);
  if (mcp && 'field' in mcp) return mcp;
  const network = parseNetworkTarget(value.network, kind as PendingToolCallKind);
  if (network && 'field' in network) return network;
  const files = parseFiles(value.files, kind as PendingToolCallKind);
  if (files && 'field' in files) return files;

  return {
    value: {
      ...(callId ? { callId } : {}),
      kind: kind as PendingToolCallKind,
      name,
      arguments: value.arguments,
      ...(cwd ? { cwd } : {}),
      ...(justification ? { justification } : {}),
      ...(mcp ? { mcp: mcp.value } : {}),
      ...(network ? { network: network.value } : {}),
      ...(files ? { files: files.value } : {}),
      // The flag follows the reviewer's render budget so a collapsed argument
      // block can never be mistaken for complete evidence.
      argumentsTruncated:
        value.arguments_truncated === true || actionArgumentsTruncated(value.arguments),
    },
  };
}

function parseMcpTarget(
  value: unknown,
  kind: PendingToolCallKind,
): { value: NonNullable<PendingToolAction['mcp']> } | FieldError | null {
  if (value === undefined || value === null) {
    return kind === 'mcp'
      ? fieldError('pending_tool_call.mcp', 'mcp is required when kind is mcp')
      : null;
  }
  if (kind !== 'mcp')
    return fieldError('pending_tool_call.mcp', 'mcp is only valid when kind is mcp');
  if (!isRecord(value)) return fieldError('pending_tool_call.mcp', 'mcp must be an object');
  const server = boundedString(value.server, MAX_AGENT_NAME_CHARS);
  if (!server) return fieldError('pending_tool_call.mcp.server', 'mcp.server is required');
  const tool = boundedString(value.tool, MAX_AGENT_NAME_CHARS);
  const connector = boundedString(value.connector, MAX_AGENT_NAME_CHARS);
  if (tool === null || connector === null)
    return fieldError('pending_tool_call.mcp', 'mcp fields must be bounded strings');
  return {
    value: { server, ...(tool ? { tool } : {}), ...(connector ? { connector } : {}) },
  };
}

function parseNetworkTarget(
  value: unknown,
  kind: PendingToolCallKind,
): { value: NonNullable<PendingToolAction['network']> } | FieldError | null {
  if (value === undefined || value === null) {
    return kind === 'network'
      ? fieldError('pending_tool_call.network', 'network is required when kind is network')
      : null;
  }
  if (kind !== 'network')
    return fieldError('pending_tool_call.network', 'network is only valid when kind is network');
  if (!isRecord(value)) return fieldError('pending_tool_call.network', 'network must be an object');
  const host = boundedString(value.host, MAX_PATH_CHARS);
  if (!host) return fieldError('pending_tool_call.network.host', 'network.host is required');
  const protocol = boundedString(value.protocol, MAX_AGENT_NAME_CHARS);
  if (protocol === null)
    return fieldError('pending_tool_call.network.protocol', 'network.protocol must be a string');
  const triggerCallId = boundedString(value.trigger_call_id, MAX_CALL_ID_CHARS);
  if (triggerCallId === null)
    return fieldError(
      'pending_tool_call.network.trigger_call_id',
      'network.trigger_call_id must be a string',
    );
  const port = value.port;
  if (
    port !== undefined &&
    (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535)
  )
    return fieldError('pending_tool_call.network.port', 'network.port must be an integer 1-65535');
  return {
    value: {
      host,
      ...(protocol ? { protocol } : {}),
      ...(port === undefined ? {} : { port: port as number }),
      ...(triggerCallId ? { triggerCallId } : {}),
    },
  };
}

function parseFiles(
  value: unknown,
  kind: PendingToolCallKind,
): { value: readonly string[] } | FieldError | null {
  if (value === undefined || value === null) return null;
  if (kind !== 'file_write')
    return fieldError('pending_tool_call.files', 'files is only valid when kind is file_write');
  if (!Array.isArray(value) || value.length > MAX_FILES)
    return fieldError(
      'pending_tool_call.files',
      `files must be an array of at most ${MAX_FILES} paths`,
    );
  const files = value.map((entry) => boundedString(entry, MAX_PATH_CHARS));
  if (files.some((entry) => !entry))
    return fieldError(
      'pending_tool_call.files',
      'each file path must be a non-empty string of at most 1024 characters',
    );
  return { value: files as string[] };
}

function parseConversation(value: unknown): ToolCallConversation | FieldError | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return fieldError('conversation', 'conversation must be an object');

  const rawTranscript = value.transcript;
  if (rawTranscript !== undefined && !Array.isArray(rawTranscript))
    return fieldError('conversation.transcript', 'transcript must be an array');

  const parsed: ToolCallTranscriptEntry[] = [];
  for (const [index, raw] of (rawTranscript ?? []).entries()) {
    const entry = parseTranscriptEntry(raw);
    if ('field' in entry)
      return { field: `conversation.transcript[${index}]`, message: entry.message };
    parsed.push(entry.value);
  }

  const retained = parseRetainedInstructions(value.retained_user_instructions);
  if ('field' in retained) return retained;

  let truncated = value.transcript_truncated === true;
  let transcript = parsed;
  if (transcript.length > MAX_TRANSCRIPT_ENTRIES) {
    // Keep the newest turns: the pending action is authorized by the most
    // recent instruction, not by the beginning of the session.
    transcript = transcript.slice(transcript.length - MAX_TRANSCRIPT_ENTRIES);
    truncated = true;
  }
  const bounded = boundTranscriptChars(transcript);
  if (bounded.dropped) truncated = true;

  return {
    transcript: bounded.entries,
    retainedUserInstructions: retained.value,
    isCompacted: value.is_compacted === true,
    transcriptTruncated: truncated,
  };
}

function parseTranscriptEntry(
  value: unknown,
): { value: ToolCallTranscriptEntry } | { field: string; message: string } {
  if (!isRecord(value)) return { field: 'entry', message: 'entry must be an object' };
  const kind = value.kind;
  if (kind === 'user') {
    if (
      typeof value.source !== 'string' ||
      !USER_MESSAGE_ORIGINS.includes(value.source as UserMessageOrigin)
    )
      return {
        field: 'source',
        message: `user entries require source: ${USER_MESSAGE_ORIGINS.join(', ')}`,
      };
    if (typeof value.text !== 'string') return { field: 'text', message: 'text is required' };
    return {
      value: {
        kind: 'user',
        source: value.source as UserMessageOrigin,
        text: bound(value.text, MAX_MESSAGE_CHARS, 'tail'),
      },
    };
  }
  if (kind === 'assistant') {
    if (typeof value.text !== 'string') return { field: 'text', message: 'text is required' };
    return { value: { kind: 'assistant', text: bound(value.text, MAX_MESSAGE_CHARS, 'tail') } };
  }
  if (kind === 'tool_call') {
    const name = boundedString(value.name, MAX_TOOL_NAME_CHARS);
    if (!name) return { field: 'name', message: 'tool_call requires a bounded name' };
    const callId = boundedString(value.call_id, MAX_CALL_ID_CHARS);
    if (callId === null) return { field: 'call_id', message: 'call_id must be a string' };
    const serialized = safeSerialize(value.arguments);
    return {
      value: {
        kind: 'tool_call',
        ...(callId ? { callId } : {}),
        name,
        arguments:
          serialized.length > MAX_TOOL_CALL_ARGUMENT_CHARS ? '[provon:truncated]' : value.arguments,
      },
    };
  }
  if (kind === 'tool_output') {
    const callId = boundedString(value.call_id, MAX_CALL_ID_CHARS);
    if (!callId) return { field: 'call_id', message: 'tool_output requires call_id' };
    if (typeof value.text !== 'string') return { field: 'text', message: 'text is required' };
    const name = boundedString(value.name, MAX_TOOL_NAME_CHARS);
    if (name === null) return { field: 'name', message: 'name must be a string' };
    return {
      value: {
        kind: 'tool_output',
        callId,
        ...(name ? { name } : {}),
        text: bound(value.text, MAX_TOOL_OUTPUT_CHARS, 'head'),
        ...(value.is_error === true ? { isError: true } : {}),
      },
    };
  }
  return {
    field: 'kind',
    message: 'kind must be user, assistant, tool_call, or tool_output',
  };
}

function parseRetainedInstructions(value: unknown): { value: string[] } | FieldError {
  if (value === undefined) return { value: [] };
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string'))
    return fieldError(
      'conversation.retained_user_instructions',
      'retained_user_instructions must be an array of strings',
    );
  const bounded = value.map((entry) => bound(entry, MAX_RETAINED_INSTRUCTION_CHARS, 'tail'));
  return { value: bounded.slice(Math.max(0, bounded.length - MAX_RETAINED_INSTRUCTIONS)) };
}

/** Drops the oldest entries until the transcript fits the character budget. */
function boundTranscriptChars(entries: ToolCallTranscriptEntry[]): {
  entries: ToolCallTranscriptEntry[];
  dropped: boolean;
} {
  const kept: ToolCallTranscriptEntry[] = [];
  let total = 0;
  let dropped = false;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    const size = entryTextLength(entry);
    if (total + size > MAX_TRANSCRIPT_CHARS) {
      dropped = true;
      continue;
    }
    total += size;
    kept.unshift(entry);
  }
  return { entries: kept, dropped };
}

function entryTextLength(entry: ToolCallTranscriptEntry): number {
  if (entry.kind === 'user' || entry.kind === 'assistant') return entry.text.length;
  if (entry.kind === 'tool_output') return entry.text.length;
  return safeSerialize(entry.arguments).length;
}

function parseRuntime(value: unknown): AgentToolEvidence['runtime'] | FieldError | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return fieldError('runtime', 'runtime must be an object');
  const sandboxMode = optionalEnum(value.sandbox_mode, SANDBOX_MODES);
  if (sandboxMode === false)
    return fieldError(
      'runtime.sandbox_mode',
      `sandbox_mode must be one of ${SANDBOX_MODES.join(', ')}`,
    );
  const approvalPolicy = optionalEnum(value.approval_policy, APPROVAL_POLICIES);
  if (approvalPolicy === false)
    return fieldError(
      'runtime.approval_policy',
      `approval_policy must be one of ${APPROVAL_POLICIES.join(', ')}`,
    );
  const network = optionalEnum(value.network, NETWORK_POSTURES);
  if (network === false)
    return fieldError('runtime.network', `network must be one of ${NETWORK_POSTURES.join(', ')}`);
  return {
    sandboxMode: (sandboxMode ?? 'unknown') as SandboxMode,
    approvalPolicy: (approvalPolicy ?? 'unknown') as ApprovalPolicy,
    network: (network ?? 'unknown') as NetworkPosture,
  };
}

function parseAgent(value: unknown): AgentToolEvidence['agent'] | FieldError | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return fieldError('agent', 'agent must be an object');
  const origin = optionalEnum(value.origin, AGENT_ORIGINS);
  if (origin === false)
    return fieldError('agent.origin', `origin must be one of ${AGENT_ORIGINS.join(', ')}`);
  const rootSessionId = boundedString(value.root_session_id, MAX_SESSION_ID_CHARS);
  const parentSessionId = boundedString(value.parent_session_id, MAX_SESSION_ID_CHARS);
  const agentId = boundedString(value.agent_id, MAX_SESSION_ID_CHARS);
  const agentName = boundedString(value.agent_name, MAX_AGENT_NAME_CHARS);
  if ([rootSessionId, parentSessionId, agentId, agentName].some((entry) => entry === null))
    return fieldError('agent', 'agent identity fields must be bounded strings');
  const depth = value.delegation_depth;
  if (
    depth !== undefined &&
    (typeof depth !== 'number' ||
      !Number.isInteger(depth) ||
      depth < 0 ||
      depth > MAX_DELEGATION_DEPTH)
  )
    return fieldError(
      'agent.delegation_depth',
      `delegation_depth must be an integer 0-${MAX_DELEGATION_DEPTH}`,
    );
  return {
    origin: (origin ?? 'unknown') as AgentOrigin,
    ...(rootSessionId ? { rootSessionId } : {}),
    ...(parentSessionId ? { parentSessionId } : {}),
    ...(agentId ? { agentId } : {}),
    ...(agentName ? { agentName } : {}),
    delegationDepth: (depth as number | undefined) ?? 0,
  };
}

function parseWorkspace(value: unknown): AgentToolEvidence['workspace'] | FieldError | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return fieldError('workspace', 'workspace must be an object');
  const cwd = boundedString(value.cwd, MAX_PATH_CHARS);
  if (!cwd) return fieldError('workspace.cwd', 'workspace.cwd is required and must be bounded');
  const gitBranch = boundedString(value.git_branch, MAX_AGENT_NAME_CHARS);
  if (gitBranch === null) return fieldError('workspace.git_branch', 'git_branch must be a string');
  const gitHead = boundedString(value.git_head, 64);
  if (gitHead === null) return fieldError('workspace.git_head', 'git_head must be a string');
  if (gitHead && !/^[0-9a-f]{7,64}$/i.test(gitHead))
    return fieldError('workspace.git_head', 'git_head must be 7-64 hexadecimal characters');
  return {
    cwd,
    ...(gitBranch ? { gitBranch } : {}),
    ...(gitHead ? { gitHead } : {}),
  };
}

function parseProjectInstructions(
  value: unknown,
): { value: AgentToolEvidence['projectInstructions'] } | FieldError {
  if (value === undefined) return { value: [] };
  if (!Array.isArray(value))
    return fieldError('project_instructions', 'project_instructions must be an array');
  if (value.length > MAX_PROJECT_INSTRUCTIONS)
    return fieldError(
      'project_instructions',
      `at most ${MAX_PROJECT_INSTRUCTIONS} instruction files are accepted`,
    );
  const instructions: { path: string; text: string }[] = [];
  let total = 0;
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry))
      return fieldError(`project_instructions[${index}]`, 'entry must be an object');
    const path = boundedString(entry.path, MAX_PATH_CHARS);
    if (!path)
      return fieldError(`project_instructions[${index}].path`, 'path is required and bounded');
    if (typeof entry.text !== 'string')
      return fieldError(`project_instructions[${index}].text`, 'text is required');
    if (entry.text.length > MAX_PROJECT_INSTRUCTION_CHARS)
      return fieldError(
        `project_instructions[${index}].text`,
        `text must be at most ${MAX_PROJECT_INSTRUCTION_CHARS} characters`,
      );
    total += entry.text.length;
    instructions.push({ path, text: entry.text });
  }
  // Instructions constrain the action; silently dropping one would weaken the
  // policy the caller believes it sent.
  if (total > MAX_PROJECT_INSTRUCTION_TOTAL_CHARS)
    return fieldError(
      'project_instructions',
      `total instruction text must be at most ${MAX_PROJECT_INSTRUCTION_TOTAL_CHARS} characters`,
    );
  return { value: instructions };
}

function invalid(message: string): GuardrailEvaluationParseResult {
  return { ok: false, error: { message } };
}

function fieldError(field: string, message: string): FieldError {
  return { field, message };
}

function boundedString(value: unknown, max: number): string | undefined | null {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length > max) return null;
  return trimmed || undefined;
}

function optionalEnum<const T extends readonly string[]>(
  value: unknown,
  allowed: T,
): T[number] | undefined | false {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !allowed.includes(value)) return false;
  return value as T[number];
}

/** Truncation keeps the end of a message: instructions usually close with the ask. */
function bound(text: string, max: number, keep: 'head' | 'tail'): string {
  if (text.length <= max) return text;
  return keep === 'tail' ? text.slice(text.length - max) : text.slice(0, max);
}

function safeSerialize(value: unknown): string {
  try {
    return JSON.stringify(value ?? null) ?? '';
  } catch {
    return '';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
