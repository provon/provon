import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type {
  McpCallToolOutput,
  McpConnectionPool,
  McpUpstreamCredential,
} from '@provon/mcp/connection-pool';
import { assertAllowedMcpServer, type McpOutboundUrlPolicy } from '@provon/mcp/outbound-url';
import type { McpServerRecord } from '@provon/mcp/servers';
import {
  normalizeUpstreamBaseUrl,
  serverCanProxy,
  serverHasConnectionTarget,
} from '@provon/mcp/servers';
import type { McpToolRecord } from '@provon/mcp/tools';
import { MCP_ERROR_CODES } from '@provon/mcp/jsonrpc';
import { buildOutboundHeaders } from './credentials.js';
import { mapUpstreamError, McpUpstreamTimeoutError } from './rpc-errors.js';
import { startMcpSpan } from './otel.js';
import { ConcurrencyLimiter, FixedWindowRateLimiter } from './limits.js';

export interface NodeMcpPoolOptions {
  /** Per-server concurrent in-flight calls. Default 4. */
  concurrency?: number;
  /** Per (serverId:toolName) requests per minute. Default 120. */
  rpmLimit?: number;
  /** Per-call timeout ms. Default 30000. */
  callTimeoutMs?: number;
  /** Connect (initialize) timeout ms. Default 15000. */
  connectTimeoutMs?: number;
  /** Max ms a call waits for a connection slot before failing. Default 15000. */
  queueTimeoutMs?: number;
  /** Idle ms after which a cached connection is closed and re-opened. Default 300000. */
  idleTtlMs?: number;
  /** Client info advertised on the initialize handshake. */
  clientName?: string;
  clientVersion?: string;
  outboundUrlPolicy?: McpOutboundUrlPolicy;
  now?: () => number;
}

interface ConnectedServer {
  client: Client;
  limiter: ConcurrencyLimiter;
  /**
   * The `credentialIdentity` (sealed credential row id + secret version) the
   * cached connection was authenticated with. Compared on the next call: when
   * it changes the primary credential was rotated, so the connection is dropped
   * and re-established. Anonymous connections cache the empty string.
   */
  credentialIdentity: string;
  lastUsedAtMs: number;
}

interface PendingConnection {
  credentialIdentity: string;
  promise: Promise<ConnectedServer>;
}

const DEFAULT_CONCURRENCY = 4;
const DEFAULT_RPM = 120;
const DEFAULT_CALL_TIMEOUT_MS = 30_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_QUEUE_TIMEOUT_MS = 15_000;
const DEFAULT_IDLE_TTL_MS = 300_000;
/** Upper bound on acquireConnection re-checks while joining rotated handshakes. */
const MAX_ACQUIRE_ATTEMPTS = 3;

/** Raised inside a single-flight handshake when a newer rotation won the slot. */
class StaleHandshakeError extends Error {
  constructor() {
    super('MCP handshake was superseded by a credential rotation');
    this.name = 'StaleHandshakeError';
  }
}

/**
 * Node-only outbound Federation connection pool.
 *
 * This is the sole place the official v2 `@modelcontextprotocol/client` is used
 * to reach enterprise MCP / OpenAPI services. It implements the runtime-agnostic
 * `McpConnectionPool` port declared in `@provon/mcp` and owns:
 *   - per-server connection reuse with a single-flight handshake, a bounded
 *     concurrency semaphore (with queue timeout), credential-rotation drop and
 *     idle TTL reaping;
 *   - sealed outbound credential -> request-header assembly (inbound Bearer is
 *     never forwarded; the secret never hits spans);
 *   - per-(server,tool) RPM limiting;
 *   - per-call timeout enforced by the SDK's own AbortSignal, so a timed-out
 *     request is cancelled rather than left in flight;
 *   - upstream error -> stable JSON-RPC code mapping, with the poisoned
 *     connection evicted on every transport/session/timeout failure so the next
 *     call reconnects (429 keeps the healthy session).
 *
 * The Cloudflare Worker entrypoint does NOT inject or construct this.
 */
export class NodeMcpConnectionPool implements McpConnectionPool {
  private readonly connections = new Map<string, ConnectedServer>();
  private readonly connecting = new Map<string, PendingConnection>();
  private readonly rateLimiter: FixedWindowRateLimiter;
  private readonly concurrency: number;
  private readonly callTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly queueTimeoutMs: number;
  private readonly idleTtlMs: number;
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly now: () => number;
  private readonly idleSweepTimer: ReturnType<typeof setInterval>;
  readonly outboundUrlPolicy: McpOutboundUrlPolicy;

  constructor(options: NodeMcpPoolOptions = {}) {
    this.concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
    this.callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.queueTimeoutMs = options.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS;
    this.idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
    this.clientName = options.clientName ?? 'provon-node-server';
    this.clientVersion = options.clientVersion ?? '0.1.0';
    this.now = options.now ?? Date.now;
    this.outboundUrlPolicy = options.outboundUrlPolicy ?? {};
    const rpm = options.rpmLimit ?? DEFAULT_RPM;
    this.rateLimiter = new FixedWindowRateLimiter(60_000, rpm);
    this.idleSweepTimer = setInterval(() => this.sweepIdle(), this.idleTtlMs);
    this.idleSweepTimer.unref?.();
  }

  async listTools(
    server: McpServerRecord,
    credential: McpUpstreamCredential,
  ): Promise<McpToolRecord[]> {
    // Read-only: one safe retry on a poisoned session, evicting the bad
    // connection between attempts.
    try {
      return await this.requestListTools(server, credential);
    } catch (err) {
      if (mapUpstreamError(err).code === MCP_ERROR_CODES.RATE_LIMITED) throw err;
      await this.evict(server.id);
      return this.requestListTools(server, credential);
    }
  }

  async callTool(
    server: McpServerRecord,
    credential: McpUpstreamCredential,
    toolName: string,
    args: unknown,
  ): Promise<McpCallToolOutput> {
    const rate = this.rateLimiter.check(`${server.id}:${toolName}`, this.now());
    if (!rate.allowed) {
      return { content: [], isError: true, rpcErrorCode: MCP_ERROR_CODES.RATE_LIMITED };
    }

    const span = startMcpSpan({
      method: 'tools/call',
      toolName,
      serverId: server.id,
      sourceKind: server.sourceKind,
      // Federated outbound calls are made on behalf of an external caller; the
      // per-principal audit record is produced by the ingress tool gateway.
      principalKind: 'api_key',
      outcome: 'ok',
    });

    let conn: ConnectedServer;
    try {
      conn = await this.acquireConnection(server, credential, true);
    } catch (err) {
      const mapped = mapUpstreamError(err);
      span.end({ code: mapped.code, outcome: mapped.outcome, error: mapped.message });
      return { content: [], isError: true, rpcErrorCode: mapped.code };
    }

    const release = await conn.limiter.acquire(this.queueTimeoutMs);
    try {
      const result = await conn.client.callTool(
        { name: toolName, arguments: (args ?? {}) as Record<string, unknown> },
        { timeout: this.callTimeoutMs },
      );
      conn.lastUsedAtMs = this.now();
      span.end({ outcome: result.isError ? 'upstream_error' : 'ok' });
      return {
        content: result.content,
        ...(result.structuredContent === undefined
          ? {}
          : { structuredContent: result.structuredContent }),
        isError: result.isError ?? false,
      };
    } catch (err) {
      // The SDK cancelled the request on timeout; any other transport/session
      // failure means the cached stream is poisoned. 429 keeps the connection —
      // the session is healthy and reconnecting would only amplify the limit.
      const mapped = mapUpstreamError(err);
      if (mapped.code !== MCP_ERROR_CODES.RATE_LIMITED) await this.evict(server.id);
      span.end({ code: mapped.code, outcome: mapped.outcome, error: mapped.message });
      return { content: [], isError: true, rpcErrorCode: mapped.code };
    } finally {
      release();
    }
  }

  /** Close and drop every cached connection. Called from server cleanup. */
  async close(): Promise<void> {
    clearInterval(this.idleSweepTimer);
    const pending = [...this.connections.values()].map((conn) =>
      conn.client.close().catch(() => undefined),
    );
    this.connections.clear();
    this.connecting.clear();
    await Promise.all(pending);
  }

  // -- internals -----------------------------------------------------------

  private async requestListTools(
    server: McpServerRecord,
    credential: McpUpstreamCredential,
  ): Promise<McpToolRecord[]> {
    const conn = await this.acquireConnection(server, credential, false);
    const release = await conn.limiter.acquire(this.queueTimeoutMs);
    try {
      const result = await conn.client.listTools(undefined, { timeout: this.callTimeoutMs });
      conn.lastUsedAtMs = this.now();
      return result.tools.map((tool) => this.toToolRecord(server, tool));
    } finally {
      release();
    }
  }

  private async acquireConnection(
    server: McpServerRecord,
    credential: McpUpstreamCredential,
    requireReachable: boolean,
  ): Promise<ConnectedServer> {
    const identity = credentialIdentityOf(credential);
    for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt += 1) {
      const cached = this.connections.get(server.id);
      if (cached) {
        if (cached.credentialIdentity !== identity) {
          await this.evict(server.id);
          continue;
        }
        if (this.now() - cached.lastUsedAtMs >= this.idleTtlMs) {
          await this.evict(server.id);
          continue;
        }
        cached.lastUsedAtMs = this.now();
        return cached;
      }
      const pending = this.connecting.get(server.id);
      if (pending) {
        // Join the single-flight handshake. On rejection the handshake slot has
        // already been cleared, so propagate — the caller may retry the whole
        // operation rather than racing a second initialize.
        await pending.promise;
        continue;
      }
      try {
        return await this.openConnection(server, credential, identity, requireReachable);
      } catch (err) {
        if (err instanceof StaleHandshakeError) continue;
        throw err;
      }
    }
    throw new Error(`MCP server '${server.id}' connection could not be established`);
  }

  private openConnection(
    server: McpServerRecord,
    credential: McpUpstreamCredential,
    identity: string,
    requireReachable: boolean,
  ): Promise<ConnectedServer> {
    const promise = this.connect(server, credential, requireReachable).then((client) => ({
      client,
      limiter: new ConcurrencyLimiter(this.concurrency),
      credentialIdentity: identity,
      lastUsedAtMs: this.now(),
    }));
    const pending: PendingConnection = { credentialIdentity: identity, promise };
    this.connecting.set(server.id, pending);
    return promise
      .then((connected) => {
        // Publish only the winner: a rotation that started a newer handshake
        // must not be overwritten by a late older one. The loser closes its own
        // upstream session and signals every waiter to re-resolve from the top.
        if (this.connecting.get(server.id) === pending) {
          this.connections.set(server.id, connected);
          return connected;
        }
        void connected.client.close().catch(() => undefined);
        throw new StaleHandshakeError();
      })
      .finally(() => {
        if (this.connecting.get(server.id) === pending) this.connecting.delete(server.id);
      });
  }

  private async connect(
    server: McpServerRecord,
    credential: McpUpstreamCredential,
    requireReachable: boolean,
  ): Promise<Client> {
    const canConnect = requireReachable
      ? serverCanProxy(server)
      : serverHasConnectionTarget(server);
    if (!canConnect) {
      const requirement = requireReachable
        ? 'must be enabled, probed reachable, and have a base URL'
        : 'must be enabled and have a base URL';
      throw new Error(`MCP server '${server.id}' cannot connect (${requirement})`);
    }
    await assertAllowedMcpServer(server, this.outboundUrlPolicy);
    const headers = buildOutboundHeaders(credential);
    const url = new URL(normalizeUpstreamBaseUrl(server.baseUrl as string));
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers, redirect: 'error' },
    });

    const client = new Client({ name: this.clientName, version: this.clientVersion });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new McpUpstreamTimeoutError(this.connectTimeoutMs)),
        this.connectTimeoutMs,
      );
    });
    try {
      await Promise.race([client.connect(transport), timeout]);
      return client;
    } catch (err) {
      await client.close().catch(() => undefined);
      throw err;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private async evict(serverId: string): Promise<void> {
    const conn = this.connections.get(serverId);
    if (!conn) return;
    this.connections.delete(serverId);
    await conn.client.close().catch(() => undefined);
  }

  private sweepIdle(): void {
    const now = this.now();
    for (const [serverId, conn] of this.connections) {
      if (now - conn.lastUsedAtMs >= this.idleTtlMs) void this.evict(serverId);
    }
  }

  private toToolRecord(
    server: McpServerRecord,
    tool: { name: string; description?: string; inputSchema?: Record<string, unknown> },
  ): McpToolRecord {
    return {
      id: '', // provisional; the control plane assigns a persisted id on sync
      organizationId: server.organizationId,
      projectId: server.projectId,
      serverId: server.id,
      source: 'federation',
      normalizedToolName: tool.name,
      title: tool.name,
      description: tool.description ?? '',
      inputSchema: tool.inputSchema ?? {},
      publishState: 'draft',
      catalogVersion: 0,
      lastSyncedAt: null,
    };
  }
}

/**
 * The opaque identity a cached connection is keyed on. Anonymous connections
 * key on the empty string, so rotating from anonymous → authenticated (or vice
 * versa) also drops and reconnects.
 */
function credentialIdentityOf(credential: McpUpstreamCredential): string {
  return credential?.credentialIdentity ?? '';
}

/** Composition-root factory: returns the port plus the Node-only close handle. */
export function createNodeMcpConnectionPool(options?: NodeMcpPoolOptions): NodeMcpConnectionPool {
  return new NodeMcpConnectionPool(options);
}
