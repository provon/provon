import type { ToolCallIdentity } from './action-hash.js';
import { ProvonError } from './errors.js';
import { isRecord, normalizeJson } from './json.js';
import type { GuardRequest, JsonObject, JsonValue } from './types.js';

export interface PreparedGuardRequest {
  body: JsonObject;
  toolCall: ToolCallIdentity;
}

const TOOL_CALL_KINDS = new Set<string>([
  'shell',
  'file_write',
  'network',
  'mcp',
  'terminal_input',
  'permissions',
  'native_tool',
]);

function invalidRequest(message: string): ProvonError {
  return new ProvonError(message, { code: 'invalid_request' });
}

function optionalStringField(
  record: Record<string, unknown>,
  key: string,
  path: string,
): string | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw invalidRequest(`${path} must be a string.`);
  return value;
}

function optionalRecordField(
  record: Record<string, unknown>,
  key: string,
  path: string,
): JsonObject | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) throw invalidRequest(`${path} must be an object.`);
  return value as JsonObject;
}

function stringArrayField(
  record: Record<string, unknown>,
  key: string,
  path: string,
): string[] | undefined {
  const value = record[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw invalidRequest(`${path} must be an array of strings.`);
  return value.map((item, index) => {
    if (typeof item !== 'string') {
      throw invalidRequest(`${path}[${index}] must be a string.`);
    }
    return item;
  });
}

function buildMcpTarget(value: unknown): JsonObject {
  if (!isRecord(value)) throw invalidRequest('toolCall.mcp must be an object.');
  const server = value.server;
  if (typeof server !== 'string' || server.trim().length === 0) {
    throw invalidRequest('toolCall.mcp.server is required.');
  }
  const mcp: JsonObject = { server: server.trim() };
  const tool = optionalStringField(value, 'tool', 'toolCall.mcp.tool');
  if (tool !== undefined) mcp.tool = tool;
  const connector = optionalStringField(value, 'connector', 'toolCall.mcp.connector');
  if (connector !== undefined) mcp.connector = connector;
  return mcp;
}

function buildNetworkTarget(value: unknown): JsonObject {
  if (!isRecord(value)) throw invalidRequest('toolCall.network must be an object.');
  const host = value.host;
  if (typeof host !== 'string' || host.trim().length === 0) {
    throw invalidRequest('toolCall.network.host is required.');
  }
  const network: JsonObject = { host: host.trim() };
  const protocol = optionalStringField(value, 'protocol', 'toolCall.network.protocol');
  if (protocol !== undefined) network.protocol = protocol;
  const triggerCallId = optionalStringField(
    value,
    'triggerCallId',
    'toolCall.network.triggerCallId',
  );
  if (triggerCallId !== undefined) network.triggerCallId = triggerCallId;
  if (value.port !== undefined && value.port !== null) {
    const port = value.port;
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw invalidRequest('toolCall.network.port must be an integer 1-65535.');
    }
    network.port = port;
  }
  return network;
}

function buildFiles(value: unknown): string[] {
  if (!Array.isArray(value)) throw invalidRequest('toolCall.files must be an array of strings.');
  return value.map((item, index) => {
    if (typeof item !== 'string') {
      throw invalidRequest(`toolCall.files[${index}] must be a string.`);
    }
    return item;
  });
}

function toolCallIdentityFromRecord(record: Record<string, unknown>): ToolCallIdentity {
  const kind = record.kind;
  if (typeof kind !== 'string' || kind.length === 0) {
    throw invalidRequest('toolCall.kind is required.');
  }
  const rawName = record.name;
  if (typeof rawName !== 'string' || rawName.trim().length === 0) {
    throw invalidRequest('toolCall.name is required.');
  }
  const rawArguments = record.arguments;
  const args =
    rawArguments === undefined || rawArguments === null ? {} : (rawArguments as JsonValue);
  return { kind, name: rawName.trim(), arguments: args };
}

function buildToolCallBody(value: unknown): JsonObject {
  if (!isRecord(value)) throw invalidRequest('toolCall must be an object.');
  const kind = value.kind;
  if (typeof kind !== 'string' || !TOOL_CALL_KINDS.has(kind)) {
    throw invalidRequest('toolCall.kind is invalid.');
  }
  const rawName = value.name;
  if (typeof rawName !== 'string' || rawName.trim().length === 0) {
    throw invalidRequest('toolCall.name is required.');
  }
  const name = rawName.trim();
  const rawArguments = value.arguments;
  const args =
    rawArguments === undefined || rawArguments === null
      ? {}
      : normalizeJson(rawArguments, 'toolCall.arguments');
  const toolCall: JsonObject = { kind, name, arguments: args };

  const callId = optionalStringField(value, 'callId', 'toolCall.callId');
  if (callId !== undefined) toolCall.callId = callId;
  const cwd = optionalStringField(value, 'cwd', 'toolCall.cwd');
  if (cwd !== undefined) toolCall.cwd = cwd;
  const justification = optionalStringField(value, 'justification', 'toolCall.justification');
  if (justification !== undefined) toolCall.justification = justification;
  if (value.argumentsTruncated !== undefined && value.argumentsTruncated !== null) {
    if (typeof value.argumentsTruncated !== 'boolean') {
      throw invalidRequest('toolCall.argumentsTruncated must be a boolean.');
    }
    toolCall.argumentsTruncated = value.argumentsTruncated;
  }

  if (kind === 'mcp') {
    if (value.mcp === undefined || value.mcp === null) {
      throw invalidRequest('toolCall.mcp is required when kind is mcp.');
    }
    toolCall.mcp = buildMcpTarget(value.mcp);
  } else if (value.mcp !== undefined && value.mcp !== null) {
    throw invalidRequest('toolCall.mcp is only valid when kind is mcp.');
  }

  if (kind === 'network') {
    if (value.network === undefined || value.network === null) {
      throw invalidRequest('toolCall.network is required when kind is network.');
    }
    toolCall.network = buildNetworkTarget(value.network);
  } else if (value.network !== undefined && value.network !== null) {
    throw invalidRequest('toolCall.network is only valid when kind is network.');
  }

  if (value.files !== undefined && value.files !== null) {
    if (kind !== 'file_write') {
      throw invalidRequest('toolCall.files is only valid when kind is file_write.');
    }
    toolCall.files = buildFiles(value.files);
  }

  return toolCall;
}

/** 将 SDK 请求规范化为唯一一份发送用 JSON，并返回其 action 身份。 */
export function prepareGuardRequest(request: GuardRequest): PreparedGuardRequest {
  const raw = request as unknown;
  if (!isRecord(raw)) throw invalidRequest('Guard request must be an object.');
  const conversationId = raw.conversationId;
  if (typeof conversationId !== 'string' || conversationId.length === 0) {
    throw invalidRequest('conversationId is required.');
  }
  const toolCallBody = buildToolCallBody(raw.toolCall);

  const bodyInput: Record<string, unknown> = { conversationId, toolCall: toolCallBody };
  if (raw.delta !== undefined && raw.delta !== null) {
    if (!Array.isArray(raw.delta)) throw invalidRequest('delta must be an array.');
    raw.delta.forEach((entry, index) => {
      if (!isRecord(entry)) throw invalidRequest(`delta[${index}] must be an object.`);
    });
    bodyInput.delta = raw.delta;
  }
  const cursor = optionalStringField(raw, 'cursor', 'cursor');
  if (cursor !== undefined) bodyInput.cursor = cursor;
  const source = optionalStringField(raw, 'source', 'source');
  if (source !== undefined) bodyInput.source = source;
  const retainedUserInstructions = stringArrayField(
    raw,
    'retainedUserInstructions',
    'retainedUserInstructions',
  );
  if (retainedUserInstructions !== undefined) {
    bodyInput.retainedUserInstructions = retainedUserInstructions;
  }
  if (raw.isCompacted !== undefined && raw.isCompacted !== null) {
    if (typeof raw.isCompacted !== 'boolean') {
      throw invalidRequest('isCompacted must be a boolean.');
    }
    bodyInput.isCompacted = raw.isCompacted;
  }
  const runtime = optionalRecordField(raw, 'runtime', 'runtime');
  if (runtime !== undefined) bodyInput.runtime = runtime;
  const agent = optionalRecordField(raw, 'agent', 'agent');
  if (agent !== undefined) bodyInput.agent = agent;
  const workspace = optionalRecordField(raw, 'workspace', 'workspace');
  if (workspace !== undefined) bodyInput.workspace = workspace;
  if (raw.projectInstructions !== undefined && raw.projectInstructions !== null) {
    if (!Array.isArray(raw.projectInstructions)) {
      throw invalidRequest('projectInstructions must be an array.');
    }
    raw.projectInstructions.forEach((item, index) => {
      if (!isRecord(item)) {
        throw invalidRequest(`projectInstructions[${index}] must be an object.`);
      }
    });
    bodyInput.projectInstructions = raw.projectInstructions;
  }

  const normalized = normalizeJson(bodyInput, 'Guard request');
  if (!isRecord(normalized)) throw invalidRequest('Guard request must be a JSON object.');
  const body = normalized as JsonObject;
  const normalizedToolCall = body.toolCall;
  if (!isRecord(normalizedToolCall)) throw invalidRequest('toolCall must be an object.');
  return {
    body,
    toolCall: toolCallIdentityFromRecord(normalizedToolCall),
  };
}

/** 校验并规范化已构造的 envelope，返回发送体与 action 身份。 */
export function prepareGuardEnvelope(envelope: JsonObject): PreparedGuardRequest {
  const normalized = normalizeJson(envelope, 'Guard envelope');
  if (!isRecord(normalized)) throw invalidRequest('Guard envelope must be a JSON object.');
  const toolCall = normalized.toolCall;
  if (!isRecord(toolCall)) throw invalidRequest('envelope.toolCall must be an object.');
  return {
    body: normalized as JsonObject,
    toolCall: toolCallIdentityFromRecord(toolCall),
  };
}
