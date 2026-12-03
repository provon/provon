import { describe, expect, it } from 'vitest';
import {
  HOSTED_TOOL_SERVER_ID,
  normalizeUpstreamBaseUrl,
  serverCanProxy,
  serverHasConnectionTarget,
  type McpServerRecord,
} from './servers.js';

function makeServer(overrides: Partial<McpServerRecord> = {}): McpServerRecord {
  return {
    id: 'mcp_srv_1',
    organizationId: 'org_1',
    projectId: 'proj_1',
    displayName: 'Acron',
    sourceKind: 'mcp',
    baseUrl: 'https://upstream.example/mcp',
    openapiSpec: null,
    enabled: true,
    connectionStatus: 'reachable',
    authStatus: 'active',
    lastPingAt: null,
    ...overrides,
  };
}

describe('mcp servers', () => {
  it('uses a null sentinel for hosted tools', () => {
    expect(HOSTED_TOOL_SERVER_ID).toBeNull();
  });

  it('only allows proxying reachable, enabled servers with a base url', () => {
    expect(serverCanProxy(makeServer())).toBe(true);
    expect(serverCanProxy(makeServer({ enabled: false }))).toBe(false);
    expect(serverCanProxy(makeServer({ connectionStatus: 'unreachable' }))).toBe(false);
    expect(serverCanProxy(makeServer({ baseUrl: null }))).toBe(false);
    expect(serverCanProxy(makeServer({ connectionStatus: 'unknown' }))).toBe(false);
    expect(serverCanProxy(makeServer({ connectionStatus: 'disabled' }))).toBe(false);
  });

  it('allows connection discovery before a probe without allowing proxy calls', () => {
    const unknown = makeServer({ connectionStatus: 'unknown' });
    expect(serverHasConnectionTarget(unknown)).toBe(true);
    expect(serverCanProxy(unknown)).toBe(false);
    expect(serverHasConnectionTarget(makeServer({ enabled: false }))).toBe(false);
    expect(serverHasConnectionTarget(makeServer({ baseUrl: null }))).toBe(false);
  });

  it('trims trailing slashes from upstream base urls', () => {
    expect(normalizeUpstreamBaseUrl('https://upstream.example/mcp/')).toBe(
      'https://upstream.example/mcp',
    );
    expect(normalizeUpstreamBaseUrl('  https://upstream.example//  ')).toBe(
      'https://upstream.example',
    );
  });
});
