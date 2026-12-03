/**
 * Federation server registry records for the MCP tool gateway.
 *
 * Neutral domain contract used by the control plane (persistence), the runtime
 * outbound adapter (services/node-server), and the ingress data plane. It carries
 * no SQL, queue, transport SDK, or HTTP concerns — those belong to the
 * persistence package and the Node runtime adapter respectively.
 */

import { createPrefixedMcpId } from './identity/mcp-uuidv7.js';
import type { McpAuthStatus } from './credentials.js';

/** Where a federated server's tools come from. */
export type McpServerSourceKind = 'mcp' | 'openapi';

/** Last-probed reachability of a federated server's HTTP connection. */
export type McpServerConnectionStatus = 'unknown' | 'reachable' | 'unreachable' | 'disabled';

/** Hosted tools are in-process and therefore have no upstream server row. */
export const HOSTED_TOOL_SERVER_ID = null;
export type HostedToolServerId = null;

/**
 * A federated MCP / OpenAPI server registered for HTTP proxying. Hosted tools
 * (serverId = null) are NOT rows here — they are synthesized from the hosted
 * registry and are never persisted.
 */
export interface McpServerRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly displayName: string;
  readonly sourceKind: McpServerSourceKind;
  readonly baseUrl: string | null;
  /** Raw OpenAPI document when sourceKind === 'openapi'. */
  readonly openapiSpec: Record<string, unknown> | null;
  readonly enabled: boolean;
  readonly connectionStatus: McpServerConnectionStatus;
  /** Independent persisted auth posture axis; NOT derived from the credential set. */
  readonly authStatus: McpAuthStatus;
  readonly lastPingAt: number | null;
}

/** Federation server record id: `mcp_srv_` prefix (underscores stripped during normalization). */
export function createMcpServerId(): string {
  return createPrefixedMcpId('mcsr');
}

/** A server has enough enabled HTTP configuration to attempt discovery or a health check. */
export function serverHasConnectionTarget(
  server: Pick<McpServerRecord, 'enabled' | 'baseUrl'>,
): boolean {
  return server.enabled && server.baseUrl !== null;
}

/**
 * A server is only safe to proxy to when it has been probed reachable and still
 * has an enabled HTTP endpoint.
 */
export function serverCanProxy(
  server: Pick<McpServerRecord, 'enabled' | 'connectionStatus' | 'baseUrl'>,
): boolean {
  return (
    server.enabled && server.connectionStatus === 'reachable' && serverHasConnectionTarget(server)
  );
}

/**
 * Normalize a raw upstream URL for outbound use. Trailing slashes are trimmed so
 * callers can append paths without doubling separators. Pure string concern;
 * credential material never touches it.
 */
export function normalizeUpstreamBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}
