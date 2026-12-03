/**
 * Outbound runtime seam for Federation Proxy mode (Node data plane only).
 *
 * These are the only seams between the pure domain and the Node runtime:
 * the connection pool lists/calls against an upstream MCP or OpenAPI service.
 * Bounded argument/content scanning lives in `guardrail.ts`.
 *
 * Credential material is unsealed inside the concrete persistence adapter and
 * handed to the pool as a resolved header value; the inbound Bearer is never
 * forwarded upstream. The Cloudflare Worker does NOT implement the connection
 * pool — the data plane lives on Node only.
 */

import type { McpServerRecord } from './servers.js';
import type { McpOutboundUrlPolicy } from './outbound-url.js';
import type { McpToolRecord } from './tools.js';

/**
 * A decrypted upstream credential, already projected onto the single outbound
 * header it carries.
 *
 * This is the *only* shape the outbound runtimes (Node connection pool, Worker
 * fetch pool, OpenAPI executors) ever see:
 *
 * - `headerName`  — the concrete header to set (`Authorization` or `X-Api-Key`);
 * - `headerValue` — the fully-resolved header value, e.g. `Bearer sk-…` or the
 *   raw api-key string. The runtimes inject it verbatim and never re-derive a
 *   `Bearer ` prefix or guess a header name;
 * - `credentialIdentity` — the stable id of the sealed credential row this was
 *   resolved from. It is *not* the secret: the Node connection pool compares it
 *   across calls to detect credential rotation and drop/reconnect, and it is
 *   safe to keep on a cached connection (never logged, never written to a span).
 *
 * The whole object is nullable: `null` means the upstream is called
 * **anonymously** and NO auth header (and in particular no empty
 * `Authorization`) is injected.
 */
export interface McpResolvedAuthHeader {
  readonly headerName: string;
  readonly headerValue: string;
  readonly credentialIdentity: string;
}

/** Null = anonymous upstream call (no auth header injected at all). */
export type McpUpstreamCredential = McpResolvedAuthHeader | null;

export interface McpCallToolOutput {
  content: unknown;
  structuredContent?: unknown;
  /** JSON-RPC error code when the upstream call failed; omitted on success. */
  rpcErrorCode?: number;
  isError: boolean;
}

export interface McpConnectionPool {
  listTools(server: McpServerRecord, credential: McpUpstreamCredential): Promise<McpToolRecord[]>;
  callTool(
    server: McpServerRecord,
    credential: McpUpstreamCredential,
    toolName: string,
    args: unknown,
  ): Promise<McpCallToolOutput>;
  /** Validate an outbound target before it is persisted or contacted. */
  readonly outboundUrlPolicy?: McpOutboundUrlPolicy;
}
