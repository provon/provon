import { afterEach, describe, expect, it, vi } from 'vitest';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpUpstreamCredential } from '@provon/mcp/connection-pool';
import { WorkerMcpConnectionPool } from './connection-pool.js';

/**
 * Worker-adapter federation transport coverage.
 *
 * The Worker pool uses a minimal Streamable HTTP fetch adapter. This suite runs
 * inside workerd (the workers vitest pool) and drives it against a controlled
 * fetch mock that emulates an MCP server. It proves the edge path — session
 * header propagation, credential injection, initialize → discover → call →
 * close — without bundling the full client SDK.
 */

type Json = Record<string, unknown>;

interface MockCapture {
  method: string;
  url: string;
  auth?: string;
  sessionId?: string;
}

function mcpServerRecord(): McpServerRecord {
  return {
    id: 'srv-fed',
    organizationId: 'org-fed',
    projectId: 'proj-fed',
    displayName: 'fixture',
    sourceKind: 'mcp',
    baseUrl: `https://upstream.test/mcp`,
    openapiSpec: null,
    enabled: true,
    connectionStatus: 'reachable',
    authStatus: 'active',
    lastPingAt: null,
  };
}

const credential: McpUpstreamCredential = {
  headerName: 'Authorization',
  headerValue: 'Bearer tok_fed_secret',
  credentialIdentity: 'cred_fed:1',
};

interface MockServerControls {
  initializeCount: () => number;
  deleteCount: () => number;
  /** When > 0, the next tools/call POST carrying a session id answers 404. */
  expireNextSessionCalls: (count: number) => void;
}

/**
 * Install a fetch mock that speaks a minimal MCP server.
 *  - Streamable HTTP: POST carries one JSON-RPC body; reply with JSON.
 */
function installMockServer(captures: MockCapture[]): MockServerControls {
  let initializes = 0;
  let deletes = 0;
  let expireCalls = 0;
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    captures.push({
      method,
      url,
      auth: headers.get('authorization') ?? undefined,
      sessionId: headers.get('mcp-session-id') ?? undefined,
    });

    if (method === 'DELETE') {
      deletes += 1;
      return new Response(null, { status: 204 });
    }

    const bodyText = typeof init?.body === 'string' ? init.body : '';
    let request: Json & { method?: string; params?: Json; id?: number | null };
    try {
      request = bodyText ? (JSON.parse(bodyText) as Json) : {};
    } catch {
      request = {};
    }

    const json = (payload: Json, extra?: Record<string, string>) =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json', ...extra },
      });

    if (method === 'GET' && url.includes('/mcp')) return new Response(null, { status: 405 });

    // The upstream reports the cached session unknown; the pool must discard
    // it and retry on a fresh handshake.
    if (expireCalls > 0 && request.method === 'tools/call' && headers.get('mcp-session-id')) {
      expireCalls -= 1;
      await new Response(null, { status: 404 }).body?.cancel();
      return new Response(null, { status: 404 });
    }

    const replyFor = (): Json | null => {
      if (request.method === 'initialize') {
        initializes += 1;
        return {
          jsonrpc: '2.0',
          id: request.id ?? 1,
          result: {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'fed-fixture', version: '1.0.0' },
          },
        };
      }
      if (request.method === 'tools/list') {
        return {
          jsonrpc: '2.0',
          id: request.id ?? 2,
          result: {
            tools: [{ name: 'fed_echo', description: 'fed echo', inputSchema: { type: 'object' } }],
          },
        };
      }
      if (request.method === 'tools/call') {
        return {
          jsonrpc: '2.0',
          id: request.id ?? 3,
          result: { content: [{ type: 'text', text: 'fed: ok' }], isError: false },
        };
      }
      return null;
    };

    if (request.method === 'notifications/initialized') {
      return new Response(null, { status: 202 });
    }

    const payload = replyFor();
    if (payload) {
      // Streamable HTTP mode: JSON response on the POST itself.
      return json(payload, { 'mcp-session-id': 'fed-1' });
    }
    return new Response(null, { status: 404 });
  });
  return {
    initializeCount: () => initializes,
    deleteCount: () => deletes,
    expireNextSessionCalls: (count: number) => {
      expireCalls = count;
    },
  };
}

describe('Worker federation transports on workerd fetch', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('streamable HTTP: initialize → discover → call, injects credential and session id', async () => {
    const captures: MockCapture[] = [];
    installMockServer(captures);
    const pool = new WorkerMcpConnectionPool({ callTimeoutMs: 5000, connectTimeoutMs: 5000 });

    const tools = await pool.listTools(mcpServerRecord(), credential);
    expect(tools.map((t) => t.normalizedToolName)).toContain('fed_echo');

    const output = await pool.callTool(mcpServerRecord(), credential, 'fed_echo', {});
    expect(output.isError).toBe(false);

    // Every egress carried the sealed credential.
    expect(captures.length).toBeGreaterThan(0);
    for (const c of captures) {
      expect(c.auth).toBe('Bearer tok_fed_secret');
    }
    // The initialize response's session id was propagated on subsequent calls.
    const callsWithSession = captures.filter((c) => c.method === 'POST' && c.sessionId);
    expect(callsWithSession.length).toBeGreaterThan(0);
  });

  it('reuses the isolate-cached session: one handshake across repeated calls', async () => {
    const captures: MockCapture[] = [];
    const mock = installMockServer(captures);
    const pool = new WorkerMcpConnectionPool({ callTimeoutMs: 5000, connectTimeoutMs: 5000 });

    await pool.listTools(mcpServerRecord(), credential);
    expect(mock.initializeCount()).toBe(1);
    await pool.callTool(mcpServerRecord(), credential, 'fed_echo', {});
    await pool.callTool(mcpServerRecord(), credential, 'fed_echo', {});
    expect(mock.initializeCount()).toBe(1);
    // No DELETE while the session stays cached and in use.
    expect(mock.deleteCount()).toBe(0);
  });

  it('rebuilds once when the upstream reports the cached session expired, and tears it down in the background', async () => {
    const captures: MockCapture[] = [];
    const mock = installMockServer(captures);
    const pool = new WorkerMcpConnectionPool({ callTimeoutMs: 5000, connectTimeoutMs: 5000 });
    const background: Array<Promise<void>> = [];
    const ctx = { waitUntil: (task: Promise<void>) => void background.push(task) };

    await pool.runWithinRequestContext(ctx, async () => {
      const first = await pool.callTool(mcpServerRecord(), credential, 'fed_echo', {});
      expect(first.isError).toBe(false);
      expect(mock.initializeCount()).toBe(1);

      mock.expireNextSessionCalls(1);
      const retried = await pool.callTool(mcpServerRecord(), credential, 'fed_echo', {});
      expect(retried.isError).toBe(false);
    });

    // One discard handshake + one fresh handshake, no caller-visible failure.
    expect(mock.initializeCount()).toBe(2);
    // The stale session teardown was scheduled behind the response, not awaited.
    expect(background.length).toBeGreaterThan(0);
    await Promise.all(background);
    expect(mock.deleteCount()).toBe(1);
  });
});
