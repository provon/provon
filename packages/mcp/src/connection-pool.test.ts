import { describe, expect, it } from 'vitest';
import type {
  McpCallToolOutput,
  McpConnectionPool,
  McpUpstreamCredential,
} from './connection-pool.js';
import type { McpToolRecord } from './tools.js';
import type { McpServerRecord } from './servers.js';

/**
 * Type-conformance + behavior smoke test for the outbound seam. This compiles a
 * fake connection pool against the `McpConnectionPool` interface so the shape
 * is checked without pulling in a real HTTP runtime.
 */
const fakeServer = {
  id: 'srv_1',
  organizationId: 'org_1',
  projectId: 'proj_1',
  displayName: 'Upstream',
  sourceKind: 'mcp',
  baseUrl: 'https://upstream.example/mcp',
  openapiSpec: null,
  enabled: true,
  connectionStatus: 'reachable',
  lastPingAt: null,
} satisfies McpServerRecord;

const fakeTool: McpToolRecord = {
  id: 'tool_1',
  organizationId: 'org_1',
  projectId: 'proj_1',
  serverId: 'srv_1',
  source: 'federation',
  normalizedToolName: 'listusers',
  title: 'List users',
  description: '',
  inputSchema: {},
  publishState: 'published',
  catalogVersion: 1,
  lastSyncedAt: null,
};

function fakePool(): McpConnectionPool {
  return {
    async listTools() {
      return [fakeTool];
    },
    async callTool(_server, _credential, toolName) {
      const output: McpCallToolOutput = { content: [`called ${toolName}`], isError: false };
      return output;
    },
  };
}

describe('McpConnectionPool seam', () => {
  it('lists and calls tools through the outbound seam', async () => {
    const pool = fakePool();
    expect(await pool.listTools(fakeServer, {} as McpUpstreamCredential)).toEqual([fakeTool]);
    const result = await pool.callTool(fakeServer, {} as McpUpstreamCredential, 'listusers', {
      a: 1,
    });
    expect(result.isError).toBe(false);
    expect(result.rpcErrorCode).toBeUndefined();
  });
});
