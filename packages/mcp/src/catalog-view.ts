/**
 * Project-level MCP tool catalog projection for the Workbench.
 *
 * The page merges two orthogonal origins into one read-only view:
 *
 *   - **hosted**  — in-process tools defined in code (e.g. web_search). They have
 *     NO `McpServerRecord` row and are NEVER written to `mcp_tools`; their
 *     `serverId` is always `null`. They are synthesized at read time from the
 *     code-defined descriptors.
 *   - **federation** — tools persisted in `mcp_tools`, proxied through a real
 *     `McpServerRecord`.
 *
 * `availability` on a row is an honest projection of *existing* facts only —
 * publish state and upstream connection health. It deliberately does NOT
 * adjudicate a principal or materialize a new authorization entity: the whole
 * endpoint is already gated by project read, and per-invocation authorization
 * stays where it belongs (the data-plane `evaluateMcpAccess`).
 */

import type { HostedToolDescriptor } from './hosted/registry.js';
import type { McpServerConnectionStatus, McpServerRecord, McpServerSourceKind } from './servers.js';
import { serverCanProxy } from './servers.js';
import type { McpPublishState, McpToolRecord } from './tools.js';

/** Where a catalog row comes from. */
export type McpCatalogToolOrigin = 'hosted' | 'federation';

/**
 * Explainable page-level availability of a catalog row.
 *
 * - `available` — published (or deprecated) and, for federation, its upstream
 *   connection is enabled and reachable.
 * - `unavailable` — the row is on the page for management but cannot be used
 *   right now; `reason` says why, using only existing state.
 */
export type McpToolPageAvailability =
  | { readonly state: 'available' }
  | {
      readonly state: 'unavailable';
      readonly reason: 'draft' | 'archived' | 'server_disabled' | 'server_unreachable';
    };

/**
 * Display-level facts about the connection a federated tool runs through.
 *
 * This intentionally carries NO upstream endpoint URL: the page shows *which*
 * server backs a tool, never how to reach it directly. `null` for hosted tools,
 * which have no upstream at all.
 */
export interface McpCatalogConnectionView {
  readonly serverId: string;
  readonly displayName: string;
  readonly sourceKind: McpServerSourceKind;
  readonly connectionStatus: McpServerConnectionStatus;
  readonly enabled: boolean;
}

/** A single row on the Workbench project-tool catalog page. */
export interface McpCatalogToolView {
  /** Stable row id: `hosted:<name>` for code tools, the persisted row id otherwise. */
  readonly id: string;
  readonly origin: McpCatalogToolOrigin;
  /** null for hosted tools — they have no upstream server row. */
  readonly serverId: string | null;
  readonly normalizedToolName: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly publishState: McpPublishState;
  readonly catalogVersion: number;
  readonly lastSyncedAt: number | null;
  /** Generic HTTP binding for OpenAPI-federated tools; null otherwise. */
  readonly httpMethod: string | null;
  readonly httpPath: string | null;
  /** Upstream connection display facts; null for hosted tools. */
  readonly connection: McpCatalogConnectionView | null;
  /** Only hosted tools may be usable without a matching allow rule. */
  readonly defaultAllowed: boolean;
  readonly availability: McpToolPageAvailability;
}

/**
 * Synthesize a hosted (in-process) catalog row from a code-defined descriptor.
 *
 * No `McpServerRecord` is created and no `mcp_tools` row is touched: the id is a
 * synthetic `hosted:<name>` marker and `serverId` stays `null`.
 */
export function hostedDescriptorToCatalogView(
  descriptor: HostedToolDescriptor,
  catalogVersion: number,
): McpCatalogToolView {
  return {
    id: `hosted:${descriptor.name}`,
    origin: 'hosted',
    serverId: null,
    normalizedToolName: descriptor.name,
    title: descriptor.title,
    description: descriptor.description,
    inputSchema: descriptor.inputSchema,
    publishState: 'published',
    catalogVersion,
    lastSyncedAt: null,
    httpMethod: null,
    httpPath: null,
    connection: null,
    defaultAllowed: descriptor.defaultAllow === true,
    availability: { state: 'available' },
  };
}

function availabilityForFederation(
  publishState: McpPublishState,
  server: McpServerRecord | null,
): McpToolPageAvailability {
  if (publishState === 'draft') return { state: 'unavailable', reason: 'draft' };
  if (publishState === 'archived') return { state: 'unavailable', reason: 'archived' };
  if (!server) return { state: 'unavailable', reason: 'server_unreachable' };
  if (!server.enabled) return { state: 'unavailable', reason: 'server_disabled' };
  if (!serverCanProxy(server)) return { state: 'unavailable', reason: 'server_unreachable' };
  return { state: 'available' };
}

/**
 * Project a persisted federation row onto the catalog page, joining it with
 * its upstream server for display. Hosted tools are code-defined and must use
 * `hostedDescriptorToCatalogView`; a persisted row without a server is invalid.
 *
 * The server lookup may be `null` defensively, in which case the row projects
 * as unavailable rather than throwing.
 */
export function catalogViewFromPersistedTool(
  tool: McpToolRecord,
  server: McpServerRecord | null,
): McpCatalogToolView {
  if (tool.serverId === null) {
    throw new Error(
      'Persisted hosted tools are invalid; synthesize hosted tools from descriptors.',
    );
  }
  const connection: McpCatalogConnectionView | null = server
    ? {
        serverId: server.id,
        displayName: server.displayName,
        sourceKind: server.sourceKind,
        connectionStatus: server.connectionStatus,
        enabled: server.enabled,
      }
    : null;

  return {
    id: tool.id,
    origin: 'federation',
    serverId: tool.serverId,
    normalizedToolName: tool.normalizedToolName,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
    publishState: tool.publishState,
    catalogVersion: tool.catalogVersion,
    lastSyncedAt: tool.lastSyncedAt,
    httpMethod: tool.httpMethod ?? null,
    httpPath: tool.httpPath ?? null,
    connection,
    defaultAllowed: false,
    availability: availabilityForFederation(tool.publishState, server),
  };
}
