import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpUpstreamCredential } from '@provon/mcp/connection-pool';
import { MCP_ERROR_CODES } from '@provon/mcp/jsonrpc';
import { NodeMcpConnectionPool } from './connection-pool.js';

/**
 * Minimal in-process streamable-HTTP MCP server fixture. It speaks just enough of
 * the wire (initialize -> session id, tools/list, tools/call) for the official v2
 * client to connect. This is a test double, not production protocol code.
 */
function startFixtureServer(): Promise<{
  server: Server;
  baseUrl: string;
  initializeCount: () => number;
}> {
  return new Promise((resolve) => {
    let initializes = 0;
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        let message: { id?: number; method?: string; params?: { name?: string } };
        try {
          message = JSON.parse(body);
        } catch {
          res.statusCode = 400;
          res.end();
          return;
        }
        const reply = (result: unknown) => {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Mcp-Session-Id', 'test-session');
          res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id ?? null, result }));
        };
        if (message.method === 'initialize') {
          initializes += 1;
          reply({
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'fixture', version: '1.0.0' },
          });
          return;
        }
        if (message.method === 'notifications/initialized') {
          res.statusCode = 202;
          res.end();
          return;
        }
        if (message.method === 'tools/list') {
          reply({
            tools: [
              {
                name: 'echo',
                description: 'echoes back',
                inputSchema: { type: 'object', properties: { msg: { type: 'string' } } },
              },
            ],
          });
          return;
        }
        if (message.method === 'tools/call') {
          reply({
            content: [{ type: 'text', text: `echo: ${message.params?.name ?? ''}` }],
            isError: false,
          });
          return;
        }
        res.statusCode = 404;
        res.end();
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${port}/mcp`,
        initializeCount: () => initializes,
      });
    });
  });
}

describe('NodeMcpConnectionPool (integration against a local MCP server)', () => {
  let httpServer: Server;
  let pool: NodeMcpConnectionPool;
  let baseUrl: string;
  let initializeCount: () => number;

  beforeEach(async () => {
    const started = await startFixtureServer();
    httpServer = started.server;
    baseUrl = started.baseUrl;
    initializeCount = started.initializeCount;
    pool = new NodeMcpConnectionPool({
      callTimeoutMs: 5000,
      connectTimeoutMs: 5000,
      outboundUrlPolicy: { allowLoopback: true },
    });
  });

  afterEach(async () => {
    await pool.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  function serverFixture(): McpServerRecord {
    return {
      id: 'srv-test',
      organizationId: 'org-1',
      projectId: 'proj-1',
      displayName: 'fixture',
      sourceKind: 'mcp',
      baseUrl,
      openapiSpec: null,
      enabled: true,
      connectionStatus: 'reachable',
      lastPingAt: null,
    };
  }

  const credential: McpUpstreamCredential = { secret: 'tok_test', headerName: 'Authorization' };

  it('discovers tools over the official streamable-http client', async () => {
    const tools = await pool.listTools(serverFixture(), credential);
    expect(tools.map((t) => t.normalizedToolName)).toContain('echo');
  });

  it('invokes a tool and returns upstream content', async () => {
    const output = await pool.callTool(serverFixture(), credential, 'echo', { msg: 'hi' });
    expect(output.isError).toBe(false);
    expect(output.rpcErrorCode).toBeUndefined();
    const content = output.content as Array<{ text?: string }>;
    expect(content[0]?.text).toContain('echo');
  });

  it('discovers tools before the server is configured', async () => {
    const tools = await pool.listTools(
      { ...serverFixture(), connectionStatus: 'unknown' },
      credential,
    );
    expect(tools.map((tool) => tool.normalizedToolName)).toContain('echo');
  });

  it('single-flights the initialize handshake for concurrent cold calls and reuses it after', async () => {
    const calls = await Promise.all(
      Array.from({ length: 4 }, () =>
        pool.callTool(serverFixture(), credential, 'echo', { msg: 'x' }),
      ),
    );
    expect(calls.every((output) => !output.isError)).toBe(true);
    expect(initializeCount()).toBe(1);

    // A later sequential call rides the same cached connection.
    await pool.callTool(serverFixture(), credential, 'echo', { msg: 'y' });
    expect(initializeCount()).toBe(1);
  });

  it('re-opens the connection after the idle TTL', async () => {
    let now = 0;
    const idlePool = new NodeMcpConnectionPool({
      callTimeoutMs: 5000,
      connectTimeoutMs: 5000,
      idleTtlMs: 50,
      now: () => now,
      outboundUrlPolicy: { allowLoopback: true },
    });
    try {
      await idlePool.callTool(serverFixture(), credential, 'echo', {});
      expect(initializeCount()).toBe(1);
      now = 60;
      await new Promise((resolve) => setTimeout(resolve, 80));
      await idlePool.callTool(serverFixture(), credential, 'echo', {});
      expect(initializeCount()).toBe(2);
    } finally {
      await idlePool.close();
    }
  });

  it('keeps formal tool calls fail-closed until the server is configured', async () => {
    const output = await pool.callTool(
      { ...serverFixture(), connectionStatus: 'unknown' },
      credential,
      'echo',
      { msg: 'hi' },
    );
    expect(output).toMatchObject({
      isError: true,
      rpcErrorCode: MCP_ERROR_CODES.UPSTREAM_FAILURE,
    });
  });
});
