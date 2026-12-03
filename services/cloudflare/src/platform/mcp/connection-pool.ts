/**
 * Cloudflare Worker outbound MCP federation pool.
 *
 * The edge data plane needs only the stateless Streamable HTTP sequence used by
 * federation: initialize, notifications/initialized, tools/list, and tools/call.
 * Keeping that small fetch adapter here avoids shipping the full MCP client SDK
 * (OAuth, prompts, resources, sampling, and Node transports) beside the inbound
 * server SDK in the dedicated Worker.
 *
 * Unlike a per-call connect/request/close, sessions are reused within the
 * isolate: the initialize + initialized handshake (one or two upstream round
 * trips and the server-side session allocation) happens once per
 * (server, credential) and is single-flighted. Sessions that fail the call
 * with an expired/invalid-session response are discarded and rebuilt exactly
 * once; teardown DELETEs run behind the response through the request's
 * execution context, never on the critical path.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  McpCallToolOutput,
  McpConnectionPool,
  McpUpstreamCredential,
} from '@provon/mcp/connection-pool';
import { MCP_METHODS, type JsonRpcResponse } from '@provon/mcp/jsonrpc';
import type { McpServerRecord } from '@provon/mcp/servers';
import { normalizeUpstreamBaseUrl, serverCanProxy } from '@provon/mcp/servers';
import { assertAllowedMcpServer } from '@provon/mcp/outbound-url';
import type { McpToolRecord } from '@provon/mcp/tools';
import { mapUpstreamError, McpUpstreamTimeoutError } from './rpc-errors.js';

export interface WorkerMcpPoolOptions {
  /** Per-request timeout ms. Default 30000. */
  callTimeoutMs?: number;
  /** Initialize timeout ms. Default 15000. */
  connectTimeoutMs?: number;
  /** Background DELETE timeout ms. Default 5000. */
  teardownTimeoutMs?: number;
  /** Idle ms after which a cached session is re-opened. Default 300000. */
  idleTtlMs?: number;
  /** Max cached sessions per isolate. Default 64. */
  maxSessions?: number;
  /** Test-only loopback fixture escape hatch. */
  allowLoopback?: boolean;
  /** Client info advertised on the initialize handshake. */
  clientName?: string;
  clientVersion?: string;
  now?: () => number;
}

interface McpToolDescription {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface ToolsListResult {
  tools?: McpToolDescription[];
}

interface ToolsCallResult {
  content?: unknown;
  structuredContent?: unknown;
  isError?: boolean;
}

interface McpSession {
  url: URL;
  headers: Headers;
  protocolVersion: string;
  sessionId?: string;
  nextRequestId: number;
}

interface SessionEntry {
  readonly cacheKey: string;
  session?: McpSession;
  readonly ready: Promise<SessionEntry>;
  lastUsedAtMs: number;
  inFlight: number;
}

class McpUpstreamResponseError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'McpUpstreamResponseError';
  }
}

const DEFAULT_CALL_TIMEOUT_MS = 30_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_TEARDOWN_TIMEOUT_MS = 5_000;
const DEFAULT_IDLE_TTL_MS = 300_000;
const DEFAULT_MAX_SESSIONS = 64;
const REQUESTED_PROTOCOL_VERSION = '2025-03-26';

/**
 * Carries the inbound request's ExecutionContext so session teardowns can run
 * via waitUntil. Set by the Worker entry around both the public and
 * service-bound fetch paths; outside a request (unit tests) teardown is
 * best-effort detached.
 */
const executionContextStorage = new AsyncLocalStorage<Pick<ExecutionContext, 'waitUntil'>>();

/**
 * Per-server MCP sessions cached for the lifetime of the isolate. Worker
 * isolates are ephemeral and may be shed mid-request, so every state mutation
 * stays reconstructable by a fresh handshake.
 */
export class WorkerMcpConnectionPool implements McpConnectionPool {
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly callTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly teardownTimeoutMs: number;
  private readonly idleTtlMs: number;
  private readonly maxSessions: number;
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly allowLoopback: boolean;
  private readonly now: () => number;

  constructor(options: WorkerMcpPoolOptions = {}) {
    this.callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.teardownTimeoutMs = options.teardownTimeoutMs ?? DEFAULT_TEARDOWN_TIMEOUT_MS;
    this.idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
    this.clientName = options.clientName ?? 'provon-cloudflare-worker';
    this.clientVersion = options.clientVersion ?? '0.1.0';
    this.allowLoopback = options.allowLoopback ?? false;
    this.now = options.now ?? Date.now;
  }

  /** Run an inbound request with its ExecutionContext available for teardown. */
  runWithinRequestContext<T>(
    ctx: Pick<ExecutionContext, 'waitUntil'>,
    handle: () => Promise<T>,
  ): Promise<T> {
    return executionContextStorage.run(ctx, handle);
  }

  async listTools(
    server: McpServerRecord,
    credential: McpUpstreamCredential,
  ): Promise<McpToolRecord[]> {
    // Read-only: one retry is safe even on a bare network failure, not only on
    // an explicit expired-session response.
    const entry = await this.establish(server, credential);
    try {
      entry.inFlight += 1;
      const result = await this.request<ToolsListResult>(
        this.sessionOf(entry),
        MCP_METHODS.listTools,
        {},
        this.callTimeoutMs,
      );
      this.touch(entry);
      return (result.tools ?? []).map((tool) => this.toToolRecord(server, tool));
    } catch (error) {
      if (isRecoverableReadError(error)) {
        this.discard(entry);
        const fresh = await this.establish(server, credential);
        fresh.inFlight += 1;
        try {
          const result = await this.request<ToolsListResult>(
            this.sessionOf(fresh),
            MCP_METHODS.listTools,
            {},
            this.callTimeoutMs,
          );
          this.touch(fresh);
          return (result.tools ?? []).map((tool) => this.toToolRecord(server, tool));
        } finally {
          fresh.inFlight -= 1;
        }
      }
      throw error;
    } finally {
      entry.inFlight -= 1;
    }
  }

  async callTool(
    server: McpServerRecord,
    credential: McpUpstreamCredential,
    toolName: string,
    args: unknown,
  ): Promise<McpCallToolOutput> {
    let entry: SessionEntry;
    try {
      entry = await this.establish(server, credential);
    } catch (error) {
      return failureOutput(error);
    }
    try {
      return await this.executeCall(entry, toolName, args);
    } catch (error) {
      // tools/call may have side effects: rebuild and retry ONLY when the
      // upstream explicitly reports the cached session unknown/invalid, i.e.
      // the request never executed. On timeout the request is aborted and the
      // cached stream is discarded without a retry.
      if (isExpiredSessionError(error)) {
        this.discard(entry);
        try {
          const fresh = await this.establish(server, credential);
          return await this.executeCall(fresh, toolName, args);
        } catch (retryError) {
          return failureOutput(retryError);
        }
      }
      if (error instanceof McpUpstreamTimeoutError) this.discard(entry);
      return failureOutput(error);
    }
  }

  /** One in-flight tools/call exchange against an established session. */
  private async executeCall(
    entry: SessionEntry,
    toolName: string,
    args: unknown,
  ): Promise<McpCallToolOutput> {
    entry.inFlight += 1;
    try {
      const result = await this.request<ToolsCallResult>(
        this.sessionOf(entry),
        MCP_METHODS.callTool,
        { name: toolName, arguments: (args ?? {}) as Record<string, unknown> },
        this.callTimeoutMs,
      );
      this.touch(entry);
      return {
        content: result.content ?? [],
        ...(result.structuredContent === undefined
          ? {}
          : { structuredContent: result.structuredContent }),
        isError: result.isError ?? false,
      };
    } finally {
      entry.inFlight -= 1;
    }
  }

  private sessionOf(entry: SessionEntry): McpSession {
    if (!entry.session) throw new McpUpstreamResponseError('MCP upstream session is not open.');
    return entry.session;
  }

  // -- session lifecycle ---------------------------------------------------

  private cacheKey(server: McpServerRecord, credential: McpUpstreamCredential): string {
    return `${server.id} ${credential?.credentialIdentity ?? ''}`;
  }

  private establish(
    server: McpServerRecord,
    credential: McpUpstreamCredential,
  ): Promise<SessionEntry> {
    if (!serverCanProxy(server)) {
      return Promise.reject(
        new Error(
          `MCP server '${server.id}' is not proxyable (must be enabled, configured, and have a reachable base URL)`,
        ),
      );
    }
    const key = this.cacheKey(server, credential);
    const existing = this.sessions.get(key);
    if (existing) return this.joinExisting(key, existing, server, credential);

    // Create the entry synchronously so concurrent handshakes single-flight
    // on this promise rather than racing duplicate initializes.
    let resolveReady!: (entry: SessionEntry) => void;
    let rejectReady!: (error: unknown) => void;
    const entry: SessionEntry = {
      cacheKey: key,
      lastUsedAtMs: this.now(),
      inFlight: 0,
      ready: new Promise<SessionEntry>((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
      }),
    };
    this.handshake(server, credential)
      .then((session) => {
        entry.session = session;
        entry.lastUsedAtMs = this.now();
        this.enforceCapacity(key);
        resolveReady(entry);
      })
      .catch((error: unknown) => {
        if (this.sessions.get(key) === entry) this.sessions.delete(key);
        rejectReady(error);
      });
    this.sessions.set(key, entry);
    return entry.ready;
  }

  private async joinExisting(
    key: string,
    existing: SessionEntry,
    server: McpServerRecord,
    credential: McpUpstreamCredential,
  ): Promise<SessionEntry> {
    await existing.ready.catch(() => undefined);
    if (this.sessions.get(key) !== existing) {
      // Lost the slot to a discard/rotation while joining: follow the winner.
      const replacement = this.sessions.get(key);
      return replacement ? replacement.ready : this.establish(server, credential);
    }
    if (existing.inFlight === 0 && this.now() - existing.lastUsedAtMs >= this.idleTtlMs) {
      this.discard(existing);
      return this.establish(server, credential);
    }
    return existing;
  }

  private async handshake(
    server: McpServerRecord,
    credential: McpUpstreamCredential,
  ): Promise<McpSession> {
    await assertAllowedMcpServer(server, { allowLoopback: this.allowLoopback });
    const headers = new Headers();
    // The resolved auth header is injected verbatim. A null credential means an
    // anonymous call: no auth header (and no empty Authorization) is sent.
    if (credential) headers.set(credential.headerName, credential.headerValue);

    const session: McpSession = {
      url: new URL(normalizeUpstreamBaseUrl(server.baseUrl as string)),
      headers,
      protocolVersion: REQUESTED_PROTOCOL_VERSION,
      nextRequestId: 1,
    };
    const initialized = await this.request<{ protocolVersion?: string }>(
      session,
      MCP_METHODS.initialize,
      {
        protocolVersion: REQUESTED_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: this.clientName, version: this.clientVersion },
      },
      this.connectTimeoutMs,
      true,
    );
    session.protocolVersion = initialized.protocolVersion ?? REQUESTED_PROTOCOL_VERSION;
    // A failed initialized notification leaves no usable session: let the
    // rejection propagate so the entry is removed and no DELETE is attempted.
    await this.notify(session, MCP_METHODS.initialized);
    return session;
  }

  /** Evict oldest idle sessions beyond the isolate cache cap. */
  private enforceCapacity(protectedKey: string): void {
    while (this.sessions.size > this.maxSessions) {
      let oldest: SessionEntry | undefined;
      for (const entry of this.sessions.values()) {
        if (entry.cacheKey === protectedKey || entry.inFlight > 0) continue;
        if (!oldest || entry.lastUsedAtMs < oldest.lastUsedAtMs) oldest = entry;
      }
      if (!oldest) return;
      this.discard(oldest);
    }
  }

  private discard(entry: SessionEntry): void {
    if (this.sessions.get(entry.cacheKey) === entry) this.sessions.delete(entry.cacheKey);
    if (entry.session) this.defer(this.teardown(entry.session));
  }

  private defer(task: Promise<void>): void {
    const ctx = executionContextStorage.getStore();
    if (ctx) {
      ctx.waitUntil(task);
    } else {
      void task.catch(() => undefined);
    }
  }

  private touch(entry: SessionEntry): void {
    entry.lastUsedAtMs = this.now();
  }

  // -- wire ----------------------------------------------------------------

  private async request<T>(
    session: McpSession,
    method: string,
    params: unknown,
    timeoutMs: number,
    initialize = false,
  ): Promise<T> {
    const id = session.nextRequestId++;
    const response = await this.post(
      session,
      { jsonrpc: '2.0', id, method, params },
      timeoutMs,
      initialize,
    );
    const message = await parseMcpResponse(response);
    if (message.id !== id) {
      throw new McpUpstreamResponseError('MCP upstream returned a mismatched response id.');
    }
    if (message.error) {
      throw new McpUpstreamResponseError(
        message.error.message || 'MCP upstream returned an error.',
        response.status,
        message.error.code,
      );
    }
    return (message.result ?? {}) as T;
  }

  private async notify(session: McpSession, method: string): Promise<void> {
    const response = await this.post(session, { jsonrpc: '2.0', method }, this.callTimeoutMs);
    if (!response.ok) throw await responseError(response);
  }

  private async post(
    session: McpSession,
    body: unknown,
    timeoutMs: number,
    initialize = false,
  ): Promise<Response> {
    const headers = new Headers(session.headers);
    headers.set('accept', 'application/json, text/event-stream');
    headers.set('content-type', 'application/json');
    if (!initialize && session.sessionId) headers.set('mcp-session-id', session.sessionId);
    if (!initialize) headers.set('mcp-protocol-version', session.protocolVersion);

    const response = await fetch(session.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((error: unknown) => {
      if (isTimeoutAbort(error)) throw new McpUpstreamTimeoutError(timeoutMs);
      throw error;
    });
    if (!response.ok) throw await responseError(response);
    const sessionId = response.headers.get('mcp-session-id');
    if (sessionId) session.sessionId = sessionId;
    return response;
  }

  private async teardown(session: McpSession): Promise<void> {
    if (!session.sessionId) return;
    const headers = new Headers(session.headers);
    headers.set('mcp-session-id', session.sessionId);
    headers.set('mcp-protocol-version', session.protocolVersion);
    await fetch(session.url, {
      method: 'DELETE',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(this.teardownTimeoutMs),
    })
      .then((response) => response.body?.cancel().catch(() => undefined))
      .catch(() => undefined);
  }

  private toToolRecord(server: McpServerRecord, tool: McpToolDescription): McpToolRecord {
    return {
      id: '',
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

function failureOutput(error: unknown): McpCallToolOutput {
  const mapped = mapUpstreamError(error);
  return { content: [], isError: true, rpcErrorCode: mapped.code };
}

/** HTTP 404/400 on a cached session means it expired server-side. */
function isExpiredSessionError(error: unknown): boolean {
  return (
    error instanceof McpUpstreamResponseError && (error.status === 404 || error.status === 400)
  );
}

/** Read-only calls may also safely retry a bare network failure. */
function isRecoverableReadError(error: unknown): boolean {
  if (isExpiredSessionError(error)) return true;
  if (isTimeoutAbort(error) || error instanceof McpUpstreamTimeoutError) return false;
  if (error instanceof McpUpstreamResponseError) return false;
  return error instanceof Error;
}

function isTimeoutAbort(error: unknown): boolean {
  return (
    error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError')
  );
}

async function parseMcpResponse(response: Response): Promise<JsonRpcResponse> {
  const text = await response.text();
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
  const payload = contentType.includes('text/event-stream') ? lastSseDataPayload(text) : text;
  try {
    return JSON.parse(payload) as JsonRpcResponse;
  } catch {
    throw new McpUpstreamResponseError('MCP upstream returned an invalid JSON-RPC response.');
  }
}

function lastSseDataPayload(body: string): string {
  const payloads = body
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice('data:'.length).trim())
    .filter(Boolean);
  return payloads.at(-1) ?? '';
}

async function responseError(response: Response): Promise<McpUpstreamResponseError> {
  await response.body?.cancel().catch(() => undefined);
  return new McpUpstreamResponseError(`MCP upstream HTTP ${response.status}.`, response.status);
}

export function createWorkerMcpConnectionPool(
  options?: WorkerMcpPoolOptions,
): WorkerMcpConnectionPool {
  return new WorkerMcpConnectionPool(options);
}
