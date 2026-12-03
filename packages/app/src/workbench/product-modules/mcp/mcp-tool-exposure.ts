import type { McpCatalogToolView } from '@provon/mcp/catalog-view';
import { mcpAuthStatusIsCallable } from '@provon/mcp/credentials';
import type { McpAccessPolicy } from '@provon/mcp/policies';
import type { McpServerRecord } from '@provon/mcp/servers';
import { toolIsListable } from '@provon/mcp/tools';

/**
 * Project-level tool exposure and allow-rule coverage.
 *
 * These functions answer the three questions the MCP gateway page owns:
 * what is eligible for discovery, how much of it has an allow rule, and
 * whether a server has a setup gap. Everything is derived from the records
 * the page already loads; no authorization decision is re-implemented here.
 *
 * `listed` follows the domain's `toolIsListable`: published and deprecated
 * tools are eligible for `tools/list`. Coverage is allow-rule coverage only;
 * a matching deny rule can still block a specific principal.
 */

export interface McpToolCounts {
  total: number;
  published: number;
  draft: number;
  deprecated: number;
  archived: number;
  /** published + deprecated: both are eligible for discovery. */
  listed: number;
}

export type McpToolAccessCoverageState = 'default_allow' | 'call' | 'discover_only' | 'none';

export interface McpToolAccessCoverage {
  state: McpToolAccessCoverageState;
  /** Allow policies with `invoke` that cover this tool. */
  callRuleCount: number;
  /** Allow policies with only `read` that cover this tool. */
  discoverRuleCount: number;
}

export interface McpServerToolCoverage {
  counts: McpToolCounts;
  /** Listed tools covered by at least one allow policy with `invoke`. */
  allowedListed: number;
  /** Distinct allow policies that cover at least one listed tool. */
  allowRuleCount: number;
}

export type McpServerAttentionReason =
  | 'not_tested'
  | 'unreachable'
  | 'credential_issue'
  | 'no_tools'
  | 'nothing_published'
  | 'no_allow_rule';

export type McpSetupStepId = 'test' | 'credential' | 'sync' | 'publish' | 'allow';

export interface McpSetupStep {
  id: McpSetupStepId;
  label: string;
  actionLabel: string;
}

export interface McpCatalogExposureSummary {
  published: number;
  total: number;
}

/**
 * One project-level `Connect agent` target: a server whose published tools are
 * currently discoverable, plus the allow-rule coverage of those tools. Only
 * servers with at least one available listed tool are returned; a server with
 * published tools but no allow rule is still returned so the connect dialog can
 * explain why the agent will connect but discover nothing.
 */
export interface McpConnectTarget {
  /** Server id; also the `?mcp=` config name. */
  id: string;
  label: string;
  /** Available published/deprecated tools on this server. */
  toolCount: number;
  /** Allow-rule coverage for the discoverable tools on this server. */
  access: 'call' | 'discover_only' | 'none';
}

type CountableTool = Pick<McpCatalogToolView, 'publishState'>;

/**
 * The fields coverage needs. Both `McpCatalogToolView` (project catalog) and
 * `McpToolRecord` (one server's catalog) satisfy it, so the detail page can
 * reuse the same rules without projecting a second view type.
 */
export interface McpExposureTool extends CountableTool {
  serverId: string | null;
  normalizedToolName: string;
  defaultAllowed?: boolean;
}

export function mcpToolCounts(tools: ReadonlyArray<CountableTool>): McpToolCounts {
  const counts: McpToolCounts = {
    total: tools.length,
    published: 0,
    draft: 0,
    deprecated: 0,
    archived: 0,
    listed: 0,
  };
  for (const tool of tools) {
    counts[tool.publishState] += 1;
    if (toolIsListable(tool.publishState)) counts.listed += 1;
  }
  return counts;
}

export function mcpToolAccessCoverage(
  tool: McpExposureTool,
  policies: ReadonlyArray<McpAccessPolicy>,
): McpToolAccessCoverage {
  if (tool.defaultAllowed === true) {
    return { state: 'default_allow', callRuleCount: 0, discoverRuleCount: 0 };
  }

  let callRuleCount = 0;
  let discoverRuleCount = 0;
  for (const policy of policies) {
    if (policy.effect !== 'allow') continue;
    if (!mcpPolicyCoversTool(policy, tool)) continue;
    if (policy.actions.includes('invoke')) callRuleCount += 1;
    if (policy.actions.includes('read') && !policy.actions.includes('invoke')) {
      discoverRuleCount += 1;
    }
  }

  if (callRuleCount > 0) return { state: 'call', callRuleCount, discoverRuleCount };
  if (discoverRuleCount > 0) return { state: 'discover_only', callRuleCount, discoverRuleCount };
  return { state: 'none', callRuleCount: 0, discoverRuleCount: 0 };
}

export function mcpServerToolCoverage(
  serverId: string,
  tools: ReadonlyArray<McpExposureTool>,
  policies: ReadonlyArray<McpAccessPolicy>,
): McpServerToolCoverage {
  const serverTools = tools.filter((tool) => tool.serverId === serverId);
  const counts = mcpToolCounts(serverTools);
  const listedTools = serverTools.filter((tool) => toolIsListable(tool.publishState));

  let allowedListed = 0;
  const ruleIds = new Set<string>();
  for (const tool of listedTools) {
    if (mcpToolAccessCoverage(tool, policies).state !== 'call') continue;
    allowedListed += 1;
    for (const policy of policies) {
      if (policy.effect !== 'allow' || !policy.actions.includes('invoke')) continue;
      if (mcpPolicyCoversTool(policy, tool)) ruleIds.add(policy.id);
    }
  }

  return { counts, allowedListed, allowRuleCount: ruleIds.size };
}

export function mcpCatalogExposureSummary(
  tools: ReadonlyArray<CountableTool>,
): McpCatalogExposureSummary {
  const counts = mcpToolCounts(tools);
  return { published: counts.listed, total: counts.total };
}

/**
 * Project-level targets for `Connect agent`. A target must have at least one
 * published/deprecated tool whose page availability is `available`; draft-only
 * and unreachable servers are omitted because their `tools/list` would be empty.
 * A connectable server with published tools but no allow rule is kept and
 * marked `access: 'none'`, so the dialog can explain why the agent will
 * connect but discover nothing.
 */
export function mcpConnectTargets(
  servers: ReadonlyArray<Pick<McpServerRecord, 'id' | 'displayName' | 'enabled'>>,
  tools: ReadonlyArray<McpCatalogToolView>,
  policies: ReadonlyArray<McpAccessPolicy>,
  options: { policiesAvailable: boolean },
): McpConnectTarget[] {
  const targets: McpConnectTarget[] = [];
  for (const server of servers) {
    if (!server.enabled) continue;
    const discoverable = tools.filter(
      (tool) =>
        tool.serverId === server.id &&
        tool.availability.state === 'available' &&
        toolIsListable(tool.publishState),
    );
    if (discoverable.length === 0) continue;
    const access = options.policiesAvailable ? connectTargetAccess(discoverable, policies) : 'call';
    targets.push({
      id: server.id,
      label: server.displayName.trim() || 'Untitled server',
      toolCount: discoverable.length,
      access,
    });
  }
  return targets.sort((a, b) => a.label.localeCompare(b.label));
}

function connectTargetAccess(
  tools: ReadonlyArray<McpCatalogToolView>,
  policies: ReadonlyArray<McpAccessPolicy>,
): McpConnectTarget['access'] {
  let discoverOnly = false;
  for (const tool of tools) {
    const state = mcpToolAccessCoverage(tool, policies).state;
    if (state === 'call' || state === 'default_allow') return 'call';
    if (state === 'discover_only') discoverOnly = true;
  }
  return discoverOnly ? 'discover_only' : 'none';
}

export function mcpServerAttentionReasons(
  server: Pick<McpServerRecord, 'id' | 'enabled' | 'connectionStatus' | 'authStatus'>,
  tools: ReadonlyArray<McpExposureTool>,
  policies: ReadonlyArray<McpAccessPolicy>,
  options: { gatewayPaused: boolean; policiesAvailable: boolean },
): McpServerAttentionReason[] {
  if (options.gatewayPaused || !server.enabled) return [];

  const coverage = mcpServerToolCoverage(server.id, tools, policies);
  const reasons: McpServerAttentionReason[] = [];

  if (server.connectionStatus === 'unknown') reasons.push('not_tested');
  if (server.connectionStatus === 'unreachable' || server.connectionStatus === 'disabled') {
    reasons.push('unreachable');
  }
  if (!mcpAuthStatusIsCallable(server.authStatus)) reasons.push('credential_issue');
  if (coverage.counts.total === 0) reasons.push('no_tools');
  if (coverage.counts.total > 0 && coverage.counts.listed === 0) {
    reasons.push('nothing_published');
  }
  if (options.policiesAvailable && coverage.counts.listed > 0 && coverage.allowedListed === 0) {
    reasons.push('no_allow_rule');
  }

  return reasons;
}

export function mcpServerSetupSteps(
  server: Pick<McpServerRecord, 'id' | 'enabled' | 'connectionStatus' | 'authStatus'>,
  tools: ReadonlyArray<McpExposureTool>,
  policies: ReadonlyArray<McpAccessPolicy>,
): McpSetupStep[] {
  if (!server.enabled) return [];

  const coverage = mcpServerToolCoverage(server.id, tools, policies);
  const steps: McpSetupStep[] = [];

  if (server.connectionStatus === 'unknown') {
    steps.push({ id: 'test', label: 'Connection not tested', actionLabel: 'Test connection' });
  } else if (server.connectionStatus === 'unreachable' || server.connectionStatus === 'disabled') {
    steps.push({ id: 'test', label: 'Connection unreachable', actionLabel: 'Test connection' });
  }

  if (!mcpAuthStatusIsCallable(server.authStatus)) {
    steps.push({ id: 'credential', label: 'No usable credential', actionLabel: 'Add credential' });
  }

  if (coverage.counts.total === 0) {
    steps.push({ id: 'sync', label: 'No tools synced', actionLabel: 'Sync catalog' });
  } else if (coverage.counts.listed === 0) {
    steps.push({ id: 'publish', label: 'No tools published', actionLabel: 'Review tools' });
  }

  if (coverage.counts.listed > 0 && coverage.allowedListed === 0) {
    steps.push({
      id: 'allow',
      label: 'No allow rule covers published tools',
      actionLabel: 'Review access',
    });
  }

  return steps;
}

function mcpPolicyCoversTool(policy: McpAccessPolicy, tool: McpExposureTool): boolean {
  if (policy.toolNames !== null && !policy.toolNames.includes(tool.normalizedToolName)) {
    return false;
  }
  if (policy.serverIds === null) return true;
  if (tool.serverId === null) return false;
  return policy.serverIds.includes(tool.serverId);
}
