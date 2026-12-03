import { describe, expect, it } from 'vitest';
import {
  classifyMcpRpcError,
  mcpError,
  mcpErrorResponse,
  mcpResultResponse,
  MCP_ERROR_CODES,
  MCP_SERVER_METHODS,
} from './jsonrpc.js';

describe('json-rpc framing', () => {
  it('builds result and error responses with the correct id', () => {
    expect(mcpResultResponse('req-1', { ok: true })).toEqual({
      jsonrpc: '2.0',
      id: 'req-1',
      result: { ok: true },
    });
    const error = mcpError(MCP_ERROR_CODES.PERMISSION_DENIED, 'forbidden');
    expect(mcpErrorResponse('req-2', error)).toEqual({
      jsonrpc: '2.0',
      id: 'req-2',
      error,
    });
  });

  it('rejects unknown methods via the method-not-found code', () => {
    expect(MCP_SERVER_METHODS.has('tools/list')).toBe(true);
    expect(MCP_SERVER_METHODS.has('bogus/method')).toBe(false);
  });
});

describe('classifyMcpRpcError — diagnostics anchors', () => {
  it('maps -32601 to capability_unavailable', () => {
    expect(classifyMcpRpcError(-32601)).toBe('capability_unavailable');
  });
  it('maps -32001 and -32003 to permission_denied', () => {
    expect(classifyMcpRpcError(-32001)).toBe('permission_denied');
    expect(classifyMcpRpcError(-32003)).toBe('permission_denied');
  });
  it('maps -32000 to session_expired', () => {
    expect(classifyMcpRpcError(-32000)).toBe('session_expired');
  });
  it('maps rate limiting and leaves unknown server errors as upstream', () => {
    expect(classifyMcpRpcError(-32002)).toBe('rate_limited');
    expect(classifyMcpRpcError(-32050)).toBe('upstream_error');
  });
});
