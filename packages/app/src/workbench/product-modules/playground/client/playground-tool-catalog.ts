/**
 * Canvas-scoped MCP tool catalog for the Playground Tools panel.
 *
 * Joins two existing read projections without introducing a new endpoint:
 *  - callable snapshots (`playgrounds/tools`): what the data plane lets this
 *    principal invoke right now;
 *  - project catalog rows (`mcp/tools`): every known tool plus its origin,
 *    grouping server, and honest availability — so tools that exist but are
 *    not currently usable still show up, disabled, with a reason.
 *
 * The chat canvas only owns the in-memory selection. Whether a tool can be
 * enabled at all is decided by the MCP gateway's existing layers (publish
 * state, server health, access policy); this module never overrides them, it
 * only explains why a row is blocked.
 */
import type { McpCatalogToolView } from '@provon/mcp/catalog-view';
import type { AgentToolSnapshot } from '@provon/playground/playground';
import {
  BUILT_IN_MCPS,
  mcpBuiltInOwnsTool,
  type BuiltInMcpDefinition,
} from '../../mcp/mcp-view-model';

export interface PlaygroundToolRow {
  /** Wire name the model calls; also the checkbox key. */
  name: string;
  title: string;
  description: string;
  /** Invocable by this principal right now; blocked rows render disabled. */
  selectable: boolean;
  /** Enabled on the canvas (only meaningful when selectable). */
  enabled: boolean;
  /** Still callable, but slated for removal. */
  deprecated: boolean;
  /** Why the row cannot be enabled; null when selectable. */
  blockedReason: string | null;
}

export interface PlaygroundToolGroup {
  /** `built-in:<id>` for code-defined tools, `server:<id>` for federation. */
  key: string;
  label: string;
  kind: 'built-in' | 'server';
  rows: PlaygroundToolRow[];
}

/** Why a catalog row is absent from the caller's invocable set. */
export function playgroundToolBlockedReason(tool: McpCatalogToolView): string {
  if (tool.availability.state === 'available') {
    // Published and reachable, but listTools did not advertise it to this
    // principal: the project access policy does not cover them.
    return 'Not authorized for you';
  }
  switch (tool.availability.reason) {
    case 'draft':
      return 'Not published';
    case 'archived':
      return 'Archived';
    case 'server_disabled':
      return 'Connection disabled';
    case 'server_unreachable':
      return 'Connection unreachable';
    default:
      return 'Unavailable';
  }
}

function rowFromCatalog(
  tool: McpCatalogToolView,
  callableNames: ReadonlySet<string>,
  enabledNames: ReadonlySet<string>,
): PlaygroundToolRow {
  const selectable = callableNames.has(tool.normalizedToolName);
  return {
    name: tool.normalizedToolName,
    title: tool.title?.trim() || tool.normalizedToolName,
    description: tool.description ?? '',
    selectable,
    enabled: selectable && enabledNames.has(tool.normalizedToolName),
    deprecated: tool.publishState === 'deprecated',
    blockedReason: selectable ? null : playgroundToolBlockedReason(tool),
  };
}

function sortRows(rows: PlaygroundToolRow[]): PlaygroundToolRow[] {
  return [...rows].sort((a, b) => a.title.localeCompare(b.title));
}

/**
 * Merge the callable set and the full project catalog into grouped,
 * availability-aware tool rows for the canvas panel.
 */
export function buildPlaygroundToolGroups(input: {
  catalog: readonly McpCatalogToolView[];
  callable: readonly AgentToolSnapshot[];
  enabledToolNames: readonly string[];
}): PlaygroundToolGroup[] {
  const callableNames = new Set(input.callable.map((tool) => tool.name));
  const enabledNames = new Set(input.enabledToolNames);
  const catalogByName = new Map(input.catalog.map((tool) => [tool.normalizedToolName, tool]));

  const builtInRows = new Map<string, PlaygroundToolRow[]>();
  const looseHostedRows: PlaygroundToolRow[] = [];
  const serverRows = new Map<string, { label: string; rows: PlaygroundToolRow[] }>();

  for (const tool of input.catalog) {
    const row = rowFromCatalog(tool, callableNames, enabledNames);
    if (tool.origin === 'hosted') {
      const owner = BUILT_IN_MCPS.find((mcp) => mcpBuiltInOwnsTool(mcp, tool));
      if (owner) {
        const rows = builtInRows.get(owner.id) ?? [];
        rows.push(row);
        builtInRows.set(owner.id, rows);
      } else {
        looseHostedRows.push(row);
      }
    } else {
      const key = tool.serverId ?? 'unknown';
      const group =
        serverRows.get(key) ??
        ({
          label: tool.connection?.displayName?.trim() || 'Untitled server',
          rows: [],
        } as { label: string; rows: PlaygroundToolRow[] });
      group.rows.push(row);
      serverRows.set(key, group);
    }
  }

  // Callable but missing from the catalog projection (management plane
  // unavailable on a host, or a catalog read failure): still surface them.
  const orphanRows: PlaygroundToolRow[] = [];
  for (const tool of input.callable) {
    if (catalogByName.has(tool.name)) continue;
    orphanRows.push({
      name: tool.name,
      title: tool.title?.trim() || tool.name,
      description: tool.description ?? '',
      selectable: true,
      enabled: enabledNames.has(tool.name),
      deprecated: false,
      blockedReason: null,
    });
  }

  const groups: PlaygroundToolGroup[] = [];
  for (const mcp of BUILT_IN_MCPS) {
    const rows = builtInRows.get(mcp.id);
    if (rows && rows.length > 0) groups.push(builtInGroup(mcp, sortRows(rows)));
  }
  if (looseHostedRows.length > 0) {
    groups.push({
      key: 'built-in:other',
      label: 'Built-in tools',
      kind: 'built-in',
      rows: sortRows(looseHostedRows),
    });
  }
  if (orphanRows.length > 0) {
    groups.push({
      key: 'built-in:callable',
      label: 'Available tools',
      kind: 'built-in',
      rows: sortRows(orphanRows),
    });
  }
  for (const [key, group] of [...serverRows.entries()].sort((a, b) =>
    a[1].label.localeCompare(b[1].label),
  )) {
    groups.push({
      key: `server:${key}`,
      label: group.label,
      kind: 'server',
      rows: sortRows(group.rows),
    });
  }
  return groups;
}

function builtInGroup(mcp: BuiltInMcpDefinition, rows: PlaygroundToolRow[]): PlaygroundToolGroup {
  return {
    key: `built-in:${mcp.id}`,
    label: mcp.label,
    kind: 'built-in',
    rows,
  };
}

/** Case-insensitive match over the wire name, title, and description. */
export function playgroundToolMatchesQuery(row: PlaygroundToolRow, query: string): boolean {
  const term = query.trim().toLowerCase();
  if (!term) return true;
  return [row.name, row.title, row.description]
    .map((value) => value.toLowerCase())
    .some((value) => value.includes(term));
}

/** Toggle one tool name in a canvas selection, preserving order. */
export function toggleEnabledToolName(
  enabledToolNames: readonly string[],
  toolName: string,
): string[] {
  const next = new Set(enabledToolNames);
  if (next.has(toolName)) next.delete(toolName);
  else next.add(toolName);
  return [...next];
}
