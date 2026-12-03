/**
 * Tool catalog records. Publish state (discovery visibility) is kept separate
 * from principal authorization (who may invoke it) — the two are orthogonal and
 * adjudicated by separate layers.
 */

import { HOSTED_TOOL_SERVER_ID, type HostedToolServerId } from './servers.js';
import { createPrefixedMcpId } from './identity/mcp-uuidv7.js';

/** Whether a tool is visible during discovery. */
export type McpPublishState = 'draft' | 'published' | 'deprecated' | 'archived';

/** Origin of a tool row. */
export type McpToolSource = 'hosted' | 'federation';

/**
 * A single cataloged tool. `serverId === null` marks a hosted, in-process,
 * read-only tool; otherwise the tool is proxied through the named server.
 */
export interface McpToolRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly projectId: string;
  /** null = hosted tool (no remote upstream). */
  readonly serverId: string | HostedToolServerId;
  readonly source: McpToolSource;
  readonly normalizedToolName: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly publishState: McpPublishState;
  /** Monotonic catalog revision; a bump invalidates pinned sessions. */
  readonly catalogVersion: number;
  readonly lastSyncedAt: number | null;
  /** HTTP method for OpenAPI-federated tools; undefined for MCP-native tools. */
  readonly httpMethod?: string;
  /** HTTP path template for OpenAPI-federated tools; undefined for MCP-native. */
  readonly httpPath?: string;
}

/** Resolve a tool's origin from its `serverId`. */
export function toolOriginOf(serverId: string | HostedToolServerId): McpToolSource {
  return serverId === HOSTED_TOOL_SERVER_ID ? 'hosted' : 'federation';
}

/** Catalog tool record id: `mcp_tool_` prefix (underscores stripped during normalization). */
export function createMcpToolId(): string {
  return createPrefixedMcpId('mcto');
}

/** States a tool may appear in `tools/list`. Draft and archived are hidden. */
export const LISTABLE_PUBLISH_STATES: ReadonlySet<McpPublishState> = new Set([
  'published',
  'deprecated',
]);

/** States from which a tool may actually be invoked. Archived and draft are closed. */
export const INVOCABLE_PUBLISH_STATES: ReadonlySet<McpPublishState> = new Set([
  'published',
  'deprecated',
]);

export function toolIsListable(state: McpPublishState): boolean {
  return LISTABLE_PUBLISH_STATES.has(state);
}

export function toolIsInvocable(state: McpPublishState): boolean {
  return INVOCABLE_PUBLISH_STATES.has(state);
}

/**
 * Deprecated tools remain invocable but must surface a notice to the caller so
 * clients can migrate. Returns `null` for non-deprecated states.
 */
export function toolDeprecationNotice(state: McpPublishState): string | null {
  return state === 'deprecated'
    ? 'This tool is deprecated and may be removed in a future release.'
    : null;
}

export const MAX_TOOL_NAME_LENGTH = 128;

/**
 * Normalize a raw operation/tool name into the MCP-safe character set
 * (`[a-zA-Z0-9_-]`, lowercased): any other character becomes `_`, runs of `_`
 * collapse, surrounding underscores trim, and the result is capped at 128 chars.
 * An empty result falls back to `tool`.
 */
export function normalizeToolName(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  const name = cleaned.length > 0 ? cleaned : 'tool';
  return name.length > MAX_TOOL_NAME_LENGTH ? name.slice(0, MAX_TOOL_NAME_LENGTH) : name;
}

/**
 * Multi-server tool naming: federated tools are addressed as `<serverId>-<tool>`.
 * A call may use either the qualified name or, when unambiguous, the bare name.
 */
export function qualifyToolName(serverId: string, toolName: string): string {
  return `${serverId}-${toolName}`;
}

export function splitQualifiedToolName(
  qualified: string,
): { serverId: string; toolName: string } | null {
  const index = qualified.indexOf('-');
  if (index <= 0 || index === qualified.length - 1) return null;
  const serverId = qualified.slice(0, index);
  const toolName = qualified.slice(index + 1);
  if (serverId.length === 0 || toolName.length === 0) return null;
  return { serverId, toolName };
}
