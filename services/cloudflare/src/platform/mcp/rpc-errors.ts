import { classifyMcpRpcError, MCP_ERROR_CODES, type McpOutcomeCategory } from '@provon/mcp/jsonrpc';

export interface MappedMcpError {
  code: number;
  outcome: McpOutcomeCategory;
  message: string;
}

export class McpUpstreamTimeoutError extends Error {
  constructor(ms: number) {
    super(`MCP upstream call timed out after ${ms}ms`);
    this.name = 'McpUpstreamTimeoutError';
  }
}

function numericCode(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code: unknown }).code;
    if (typeof code === 'number' && Number.isFinite(code)) return code;
  }
  return undefined;
}

function httpStatus(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const status = (err as { status: unknown }).status;
    if (typeof status === 'number' && Number.isFinite(status)) return status;
  }
  return undefined;
}

function httpStatusToCode(status: number): number {
  if (status === 401 || status === 403) return MCP_ERROR_CODES.PERMISSION_DENIED;
  if (status === 404) return MCP_ERROR_CODES.METHOD_NOT_FOUND;
  if (status === 429) return MCP_ERROR_CODES.RATE_LIMITED;
  return MCP_ERROR_CODES.UPSTREAM_FAILURE;
}

function describe(err: unknown): string {
  if (err instanceof Error && err.message) {
    // Keep messages short and never log the upstream URL or the secret.
    return err.message.slice(0, 240);
  }
  return 'upstream failure';
}

/**
 * Map any thrown SDK / transport / network error onto a stable JSON-RPC code
 * and the outcome category the diagnostics trajectory classifier already reads.
 * Bounded: no upstream URL, header, or secret is embedded.
 */
export function mapUpstreamError(err: unknown): MappedMcpError {
  if (err instanceof McpUpstreamTimeoutError) {
    return {
      code: MCP_ERROR_CODES.UPSTREAM_FAILURE,
      outcome: 'upstream_error',
      message: err.message,
    };
  }
  const code = numericCode(err);
  if (code !== undefined) {
    return { code, outcome: classifyMcpRpcError(code), message: describe(err) };
  }
  const status = httpStatus(err);
  if (status !== undefined) {
    const mapped = httpStatusToCode(status);
    return {
      code: mapped,
      outcome: classifyMcpRpcError(mapped),
      message: `upstream HTTP ${status}`,
    };
  }
  return {
    code: MCP_ERROR_CODES.UPSTREAM_FAILURE,
    outcome: 'upstream_error',
    message: describe(err),
  };
}
