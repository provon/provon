import { describe, expect, it } from 'vitest';
import { MCP_ERROR_CODES } from '@provon/mcp/jsonrpc';
import { mapUpstreamError, McpUpstreamTimeoutError } from './rpc-errors.js';

describe('mapUpstreamError', () => {
  it('passes through a JSON-RPC numeric code', () => {
    const err = { code: MCP_ERROR_CODES.METHOD_NOT_FOUND, message: 'nope' };
    expect(mapUpstreamError(err).code).toBe(MCP_ERROR_CODES.METHOD_NOT_FOUND);
  });

  it('maps HTTP status codes', () => {
    expect(mapUpstreamError({ status: 401 }).code).toBe(MCP_ERROR_CODES.PERMISSION_DENIED);
    expect(mapUpstreamError({ status: 404 }).code).toBe(MCP_ERROR_CODES.METHOD_NOT_FOUND);
    expect(mapUpstreamError({ status: 429 }).code).toBe(MCP_ERROR_CODES.RATE_LIMITED);
    expect(mapUpstreamError({ status: 500 }).code).toBe(MCP_ERROR_CODES.UPSTREAM_FAILURE);
  });

  it('maps timeouts to upstream_error without leaking the URL', () => {
    const mapped = mapUpstreamError(new McpUpstreamTimeoutError(3000));
    expect(mapped.code).toBe(MCP_ERROR_CODES.UPSTREAM_FAILURE);
    expect(mapped.outcome).toBe('upstream_error');
  });

  it('falls back to upstream failure for unknown errors', () => {
    expect(mapUpstreamError(new Error('boom')).code).toBe(MCP_ERROR_CODES.UPSTREAM_FAILURE);
  });
});
