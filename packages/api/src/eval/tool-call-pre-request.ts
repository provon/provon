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
  type UserMessageOrigin,
} from '@provon/guardrails/types';
import type { IncrementalTranscriptEntry } from './incremental-conversation.js';

/**
 * Parses the agent-hook evaluation envelope.
 *
 * Structural violations are rejected; oversized evidence is bounded instead,
 * because a long-running session would otherwise be unguardable. Bounded
 * evidence sets the truncation flags the reviewer relies on, so a bounded
 * transcript can never be mistaken for a complete one.
 */

const MAX_DELTA_ENTRIES = 64;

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

const MAX_CONVERSATION_ID_CHARS = 256;

const MAX_SESSION_ID_CHARS = 256;

const MAX_CURSOR_CHARS = 1_024;

const MAX_ITEM_ID_CHARS = 256;

const MAX_FILES = 32;

const MAX_DELEGATION_DEPTH = 8;

const MAX_AGENT_NAME_CHARS = 256;

export type ToolCallPreParseError = {
  field?: string;
  message: string;
};

export interface ToolCallPreEnvelope {
  conversationId: string;
  cursor?: string;
  source?: AgentToolEvidence['source'];
  delta: IncrementalTranscriptEntry[];
  retainedUserInstructions: string[];
  isCompacted: boolean;
  pendingToolCall: PendingToolAction;
  runtime: NonNullable<AgentToolEvidence['runtime']>;
  agent: NonNullable<AgentToolEvidence['agent']>;
  workspace: AgentToolEvidence['workspace'];
  projectInstructions: AgentToolEvidence['projectInstructions'];
}

export type ToolCallPreParseResult =
  | { ok: true; value: ToolCallPreEnvelope }
  | { ok: false; error: ToolCallPreParseError };

export function parseToolCallPreRequest(body: unknown): ToolCallPreParseResult {
  if (!isRecord(body)) return invalid('request body must be a JSON object');
  if (body.stage !== 'tool_call_pre') return invalid('stage is required and must be tool_call_pre');

  // Breaking incremental contract: reject the cumulative envelope instead of
  // silently dropping context. Callers must send conversationId + delta.
  if ('conversation' in body)
    return {
      ok: false,
      error: fieldError(
        'conversation',
        'conversation.transcript is removed; send only new entries in delta with conversationId',
      ),
    };
  if ('sessionId' in body)
    return {
      ok: false,
      error: fieldError('sessionId', 'sessionId is replaced by the stable conversationId'),
    };

  const conversationId = boundedString(body.conversationId, MAX_CONVERSATION_ID_CHARS);
  if (!conversationId)
    return {
      ok: false,
      error: fieldError(
        'conversationId',
        'conversationId is required and must be a bounded string',
      ),
    };

  const cursor = boundedString(body.cursor, MAX_CURSOR_CHARS);
  if (cursor === null)
    return { ok: false, error: fieldError('cursor', 'cursor must be at most 1024 characters') };

  const source = optionalEnum(body.source, AGENT_HOOK_SOURCES);
  if (source === false) return invalid('source is not a supported hook source');

  const pending = parsePendingToolCall(body.toolCall);
  if ('field' in pending) return { ok: false, error: pending };

  const delta = parseDelta(body.delta);
  if ('field' in delta) return { ok: false, error: delta };

  const retained = parseRetainedInstructions(body.retainedUserInstructions);
  if ('field' in retained) return { ok: false, error: retained };

  const runtime = parseRuntime(body.runtime);
  if (runtime && 'field' in runtime) return { ok: false, error: runtime };

  const agent = parseAgent(body.agent);
  if (agent && 'field' in agent) return { ok: false, error: agent };

  const workspace = parseWorkspace(body.workspace);
  if (workspace && 'field' in workspace) return { ok: false, error: workspace };

  const projectInstructions = parseProjectInstructions(body.projectInstructions);
  if ('field' in projectInstructions) return { ok: false, error: projectInstructions };

  return {
    ok: true,
    value: {
      conversationId,
      ...(cursor ? { cursor } : {}),
      ...(source ? { source } : {}),
      delta: delta.value,
      retainedUserInstructions: retained.value,
      isCompacted: body.isCompacted === true,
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

function parseDelta(value: unknown): { value: IncrementalTranscriptEntry[] } | FieldError {
  if (value === undefined || value === null) return { value: [] };
  if (!Array.isArray(value))
    return fieldError('delta', 'delta must be an array of transcript entries');
  if (value.length > MAX_DELTA_ENTRIES)
    return fieldError('delta', `delta must contain at most ${MAX_DELTA_ENTRIES} entries`);
  const parsed: IncrementalTranscriptEntry[] = [];
  for (const [index, raw] of value.entries()) {
    const entry = parseTranscriptEntry(raw);
    if ('field' in entry)
      return { field: `delta[${index}].${entry.field}`, message: entry.message };
    parsed.push(entry.value);
  }
  return { value: parsed };
}

type FieldError = { field: string; message: string };

function parsePendingToolCall(value: unknown): { value: PendingToolAction } | FieldError {
  if (!isRecord(value)) return fieldError('toolCall', 'toolCall is required');
  const kind = value.kind;
  if (typeof kind !== 'string' || !PENDING_TOOL_CALL_KINDS.includes(kind as PendingToolCallKind))
    return fieldError(
      'toolCall.kind',
      `toolCall.kind must be one of ${PENDING_TOOL_CALL_KINDS.join(', ')}`,
    );
  const name = boundedString(value.name, MAX_TOOL_NAME_CHARS);
  if (!name)
    return fieldError(
      'toolCall.name',
      'toolCall.name is required and must be at most 256 characters',
    );
  const callId = boundedString(value.callId, MAX_CALL_ID_CHARS);
  if (callId === null)
    return fieldError('toolCall.callId', 'callId must be at most 256 characters');
  const cwd = boundedString(value.cwd, MAX_PATH_CHARS);
  if (cwd === null) return fieldError('toolCall.cwd', 'cwd must be at most 1024 characters');
  const justification = boundedString(value.justification, MAX_JUSTIFICATION_CHARS);
  if (justification === null)
    return fieldError('toolCall.justification', 'justification must be at most 512 characters');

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
        value.argumentsTruncated === true || actionArgumentsTruncated(value.arguments),
    },
  };
}

function parseMcpTarget(
  value: unknown,
  kind: PendingToolCallKind,
): { value: NonNullable<PendingToolAction['mcp']> } | FieldError | null {
  if (value === undefined || value === null) {
    return kind === 'mcp' ? fieldError('toolCall.mcp', 'mcp is required when kind is mcp') : null;
  }
  if (kind !== 'mcp') return fieldError('toolCall.mcp', 'mcp is only valid when kind is mcp');
  if (!isRecord(value)) return fieldError('toolCall.mcp', 'mcp must be an object');
  const server = boundedString(value.server, MAX_AGENT_NAME_CHARS);
  if (!server) return fieldError('toolCall.mcp.server', 'mcp.server is required');
  const tool = boundedString(value.tool, MAX_AGENT_NAME_CHARS);
  const connector = boundedString(value.connector, MAX_AGENT_NAME_CHARS);
  if (tool === null || connector === null)
    return fieldError('toolCall.mcp', 'mcp fields must be bounded strings');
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
      ? fieldError('toolCall.network', 'network is required when kind is network')
      : null;
  }
  if (kind !== 'network')
    return fieldError('toolCall.network', 'network is only valid when kind is network');
  if (!isRecord(value)) return fieldError('toolCall.network', 'network must be an object');
  const host = boundedString(value.host, MAX_PATH_CHARS);
  if (!host) return fieldError('toolCall.network.host', 'network.host is required');
  const protocol = boundedString(value.protocol, MAX_AGENT_NAME_CHARS);
  if (protocol === null)
    return fieldError('toolCall.network.protocol', 'network.protocol must be a string');
  const triggerCallId = boundedString(value.triggerCallId, MAX_CALL_ID_CHARS);
  if (triggerCallId === null)
    return fieldError('toolCall.network.triggerCallId', 'network.triggerCallId must be a string');
  const port = value.port;
  if (
    port !== undefined &&
    (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535)
  )
    return fieldError('toolCall.network.port', 'network.port must be an integer 1-65535');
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
    return fieldError('toolCall.files', 'files is only valid when kind is file_write');
  if (!Array.isArray(value) || value.length > MAX_FILES)
    return fieldError('toolCall.files', `files must be an array of at most ${MAX_FILES} paths`);
  const files = value.map((entry) => boundedString(entry, MAX_PATH_CHARS));
  if (files.some((entry) => !entry))
    return fieldError(
      'toolCall.files',
      'each file path must be a non-empty string of at most 1024 characters',
    );
  return { value: files as string[] };
}

function parseTranscriptEntry(
  value: unknown,
): { value: IncrementalTranscriptEntry } | { field: string; message: string } {
  if (!isRecord(value)) return { field: 'entry', message: 'entry must be an object' };
  const itemId = boundedString(value.id, MAX_ITEM_ID_CHARS);
  if (itemId === null) return { field: 'id', message: 'id must be at most 256 characters' };
  const id = itemId ? { id: itemId } : {};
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
        ...id,
        kind: 'user',
        source: value.source as UserMessageOrigin,
        text: bound(value.text, MAX_MESSAGE_CHARS, 'tail'),
      },
    };
  }
  if (kind === 'assistant') {
    if (typeof value.text !== 'string') return { field: 'text', message: 'text is required' };
    return {
      value: { ...id, kind: 'assistant', text: bound(value.text, MAX_MESSAGE_CHARS, 'tail') },
    };
  }
  if (kind === 'tool_call') {
    const name = boundedString(value.name, MAX_TOOL_NAME_CHARS);
    if (!name) return { field: 'name', message: 'tool_call requires a bounded name' };
    const callId = boundedString(value.callId, MAX_CALL_ID_CHARS);
    if (callId === null) return { field: 'callId', message: 'callId must be a string' };
    const serialized = safeSerialize(value.arguments);
    return {
      value: {
        ...id,
        kind: 'tool_call',
        ...(callId ? { callId } : {}),
        name,
        arguments:
          serialized.length > MAX_TOOL_CALL_ARGUMENT_CHARS ? '[provon:truncated]' : value.arguments,
      },
    };
  }
  if (kind === 'tool_output') {
    const callId = boundedString(value.callId, MAX_CALL_ID_CHARS);
    if (!callId) return { field: 'callId', message: 'tool_output requires callId' };
    if (typeof value.text !== 'string') return { field: 'text', message: 'text is required' };
    const name = boundedString(value.name, MAX_TOOL_NAME_CHARS);
    if (name === null) return { field: 'name', message: 'name must be a string' };
    return {
      value: {
        ...id,
        kind: 'tool_output',
        callId,
        ...(name ? { name } : {}),
        text: bound(value.text, MAX_TOOL_OUTPUT_CHARS, 'head'),
        ...(value.isError === true ? { isError: true } : {}),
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
      'retainedUserInstructions',
      'retainedUserInstructions must be an array of strings',
    );
  const bounded = value.map((entry) => bound(entry, MAX_RETAINED_INSTRUCTION_CHARS, 'tail'));
  return { value: bounded.slice(Math.max(0, bounded.length - MAX_RETAINED_INSTRUCTIONS)) };
}

function parseRuntime(value: unknown): AgentToolEvidence['runtime'] | FieldError | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return fieldError('runtime', 'runtime must be an object');
  const sandboxMode = optionalEnum(value.sandboxMode, SANDBOX_MODES);
  if (sandboxMode === false)
    return fieldError(
      'runtime.sandboxMode',
      `sandboxMode must be one of ${SANDBOX_MODES.join(', ')}`,
    );
  const approvalPolicy = optionalEnum(value.approvalPolicy, APPROVAL_POLICIES);
  if (approvalPolicy === false)
    return fieldError(
      'runtime.approvalPolicy',
      `approvalPolicy must be one of ${APPROVAL_POLICIES.join(', ')}`,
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
  const rootSessionId = boundedString(value.rootSessionId, MAX_SESSION_ID_CHARS);
  const parentSessionId = boundedString(value.parentSessionId, MAX_SESSION_ID_CHARS);
  const agentId = boundedString(value.agentId, MAX_SESSION_ID_CHARS);
  const agentName = boundedString(value.agentName, MAX_AGENT_NAME_CHARS);
  if ([rootSessionId, parentSessionId, agentId, agentName].some((entry) => entry === null))
    return fieldError('agent', 'agent identity fields must be bounded strings');
  const depth = value.delegationDepth;
  if (
    depth !== undefined &&
    (typeof depth !== 'number' ||
      !Number.isInteger(depth) ||
      depth < 0 ||
      depth > MAX_DELEGATION_DEPTH)
  )
    return fieldError(
      'agent.delegationDepth',
      `delegationDepth must be an integer 0-${MAX_DELEGATION_DEPTH}`,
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
  const gitBranch = boundedString(value.gitBranch, MAX_AGENT_NAME_CHARS);
  if (gitBranch === null) return fieldError('workspace.gitBranch', 'gitBranch must be a string');
  const gitHead = boundedString(value.gitHead, 64);
  if (gitHead === null) return fieldError('workspace.gitHead', 'gitHead must be a string');
  if (gitHead && !/^[0-9a-f]{7,64}$/i.test(gitHead))
    return fieldError('workspace.gitHead', 'gitHead must be 7-64 hexadecimal characters');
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
    return fieldError('projectInstructions', 'projectInstructions must be an array');
  if (value.length > MAX_PROJECT_INSTRUCTIONS)
    return fieldError(
      'projectInstructions',
      `at most ${MAX_PROJECT_INSTRUCTIONS} instruction files are accepted`,
    );
  const instructions: { path: string; text: string }[] = [];
  let total = 0;
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry))
      return fieldError(`projectInstructions[${index}]`, 'entry must be an object');
    const path = boundedString(entry.path, MAX_PATH_CHARS);
    if (!path)
      return fieldError(`projectInstructions[${index}].path`, 'path is required and bounded');
    if (typeof entry.text !== 'string')
      return fieldError(`projectInstructions[${index}].text`, 'text is required');
    if (entry.text.length > MAX_PROJECT_INSTRUCTION_CHARS)
      return fieldError(
        `projectInstructions[${index}].text`,
        `text must be at most ${MAX_PROJECT_INSTRUCTION_CHARS} characters`,
      );
    total += entry.text.length;
    instructions.push({ path, text: entry.text });
  }
  // Instructions constrain the action; silently dropping one would weaken the
  // policy the caller believes it sent.
  if (total > MAX_PROJECT_INSTRUCTION_TOTAL_CHARS)
    return fieldError(
      'projectInstructions',
      `total instruction text must be at most ${MAX_PROJECT_INSTRUCTION_TOTAL_CHARS} characters`,
    );
  return { value: instructions };
}

function invalid(message: string): ToolCallPreParseResult {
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
