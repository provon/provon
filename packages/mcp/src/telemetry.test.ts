import { describe, expect, it } from 'vitest';
import { buildMcpSpanAttributes, MCP_SPAN_ATTRS } from './telemetry.js';

describe('buildMcpSpanAttributes — bounded, no PII', () => {
  it('emits only required method/principal/outcome when optional fields are absent', () => {
    const attrs = buildMcpSpanAttributes({
      method: 'tools/call',
      principalKind: 'api_key',
      outcome: 'ok',
    });
    expect(attrs).toEqual({
      [MCP_SPAN_ATTRS.METHOD]: 'tools/call',
      [MCP_SPAN_ATTRS.PRINCIPAL_KIND]: 'api_key',
      [MCP_SPAN_ATTRS.OUTCOME]: 'ok',
    });
  });

  it('includes tool/server/rpc code when present but never nested bodies', () => {
    const attrs = buildMcpSpanAttributes({
      method: 'tools/call',
      toolName: 'listusers',
      serverId: 'srv_1',
      rpcStatusCode: -32601,
      principalKind: 'user',
      sourceKind: 'mcp',
      outcome: 'capability_unavailable',
    });
    expect(attrs[MCP_SPAN_ATTRS.TOOL_NAME]).toBe('listusers');
    expect(attrs[MCP_SPAN_ATTRS.SERVER_ID]).toBe('srv_1');
    expect(attrs[MCP_SPAN_ATTRS.RPC_STATUS_CODE]).toBe(-32601);
    // No argument/content body may appear on the span.
    expect(Object.keys(attrs).every((key) => key !== 'arguments' && key !== 'content')).toBe(true);
  });

  it('skips an empty hosted server id', () => {
    const attrs = buildMcpSpanAttributes({
      method: 'tools/list',
      serverId: null,
      principalKind: 'api_key',
      outcome: 'ok',
    });
    expect(MCP_SPAN_ATTRS.SERVER_ID in attrs).toBe(false);
  });
});
