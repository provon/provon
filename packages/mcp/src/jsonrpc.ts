/**
 * JSON-RPC 2.0 framing for the MCP transport and the reserved error-code
 * range. No official MCP SDK is used: these are the minimal frames and codes the
 * gateway needs to speak and to classify outcomes.
 *
 * Error codes:
 *   -32700  parse error
 *   -32600  invalid request
 *   -32601  method not found          -> capability_unavailable
 *   -32602  invalid params
 *   -32603  internal error
 *   -32000  session expired / re-auth  -> session_expired
 *   -32001  permission denied
 *   -32002  rate limited
 *   -32003  upstream / dependency failure
 *   -32004  gateway paused (project-wide MCP switch off) -> capability_unavailable
 */

export type JsonRpcId = string | number;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: JsonRpcId | null;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId | null;
  result?: unknown;
  error?: JsonRpcError;
}

export const MCP_ERROR_CODES = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  SESSION_EXPIRED: -32000,
  PERMISSION_DENIED: -32001,
  RATE_LIMITED: -32002,
  UPSTREAM_FAILURE: -32003,
  GATEWAY_PAUSED: -32004,
} as const;

export const MCP_METHODS = {
  initialize: 'initialize',
  initialized: 'notifications/initialized',
  ping: 'ping',
  listTools: 'tools/list',
  callTool: 'tools/call',
} as const;

export type McpMethod = (typeof MCP_METHODS)[keyof typeof MCP_METHODS];

/** Server methods a client may actively invoke (notifications excluded). */
export const MCP_SERVER_METHODS: ReadonlySet<string> = new Set([
  MCP_METHODS.initialize,
  MCP_METHODS.ping,
  MCP_METHODS.listTools,
  MCP_METHODS.callTool,
]);

export function mcpError(code: number, message: string, data?: unknown): JsonRpcError {
  const error: JsonRpcError = { code, message };
  if (data !== undefined) error.data = data;
  return error;
}

export function mcpResultResponse(id: JsonRpcId | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

export function mcpErrorResponse(id: JsonRpcId | null, error: JsonRpcError): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error };
}

/** Outcome categories consumed by diagnostics trajectory projection. */
export type McpOutcomeCategory =
  | 'ok'
  | 'capability_unavailable'
  | 'permission_denied'
  | 'session_expired'
  | 'rate_limited'
  | 'upstream_error'
  | 'internal';

/**
 * Map a JSON-RPC error code to an outcome category. Anchors match the existing
 * diagnostics trajectory classifier so outbound spans are picked up with zero
 * changes there: -32601 -> capability_unavailable, -32001/-32003 ->
 * permission_denied.
 */
export function classifyMcpRpcError(code: number): McpOutcomeCategory {
  switch (code) {
    case MCP_ERROR_CODES.METHOD_NOT_FOUND:
    case MCP_ERROR_CODES.GATEWAY_PAUSED:
      return 'capability_unavailable';
    case MCP_ERROR_CODES.SESSION_EXPIRED:
      return 'session_expired';
    case MCP_ERROR_CODES.PERMISSION_DENIED:
    case MCP_ERROR_CODES.UPSTREAM_FAILURE:
      return 'permission_denied';
    case MCP_ERROR_CODES.RATE_LIMITED:
      return 'rate_limited';
    case MCP_ERROR_CODES.PARSE_ERROR:
    case MCP_ERROR_CODES.INVALID_REQUEST:
    case MCP_ERROR_CODES.INVALID_PARAMS:
      return 'internal';
    default:
      return code >= -32099 && code <= -32000 ? 'upstream_error' : 'internal';
  }
}
