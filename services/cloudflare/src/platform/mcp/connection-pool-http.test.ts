/*
 * This suite runs in the explicit Node Vitest project:
 * it spins a real loopback HTTP server to exercise the fetch-based pool. Node
 * builtins are intentional here and must never appear in runtime (non-test)
 * edge code.
 */
/* eslint-disable no-restricted-imports */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
/* eslint-enable no-restricted-imports */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpUpstreamCredential } from '@provon/mcp/connection-pool';
import { WorkerMcpConnectionPool } from './connection-pool.js';

/**
 * The Worker pool is the fetch-based path the edge uses. It must work against a
 * real streamable-HTTP MCP server with no Node transport and no bundled client
 * SDK, while preserving the initialize/session lifecycle required by MCP.
 */
function startFixtureServer(): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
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
          res.setHeader('Mcp-Session-Id', 'worker-session');
          res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id ?? null, result }));
        };
        if (message.method === 'initialize') {
          reply({
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'worker-fixture', version: '1.0.0' },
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
      resolve({ server, baseUrl: `http://127.0.0.1:${port}/mcp` });
    });
  });
}

describe('WorkerMcpConnectionPool (fetch-based, loopback streamable-HTTP fixture)', () => {
  let httpServer: Server;
  let pool: WorkerMcpConnectionPool;
  let baseUrl: string;

  beforeEach(async () => {
    const started = await startFixtureServer();
    httpServer = started.server;
    baseUrl = started.baseUrl;
    pool = new WorkerMcpConnectionPool({
      callTimeoutMs: 5000,
      connectTimeoutMs: 5000,
      allowLoopback: true,
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });

  function serverFixture(): McpServerRecord {
    return {
      id: 'srv-worker',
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

  const credential: McpUpstreamCredential = { secret: 'tok_worker', headerName: 'Authorization' };

  it('discovers tools over the minimal streamable-HTTP client', async () => {
    const tools = await pool.listTools(serverFixture(), credential);
    expect(tools.map((t) => t.normalizedToolName)).toContain('echo');
  });

  it('invokes a tool over streamable HTTP and returns upstream content', async () => {
    const output = await pool.callTool(serverFixture(), credential, 'echo', { msg: 'hi' });
    expect(output.isError).toBe(false);
    const content = output.content as Array<{ text?: string }>;
    expect(content[0]?.text).toContain('echo');
  });
});
