import { AGENT_CATALOG, type AgentCatalogEntry } from '@provon/agent-catalog';
import type { DesktopAgentConnection } from '../desktop-host';

const catalog: readonly AgentCatalogEntry[] = AGENT_CATALOG;

export interface DesktopAgentDefinition {
  id: string;
  label: string;
  /** Short qualifier for same-engine products, e.g. `CLI` or `Desktop app`. */
  detail: string | null;
  /** Bundled logo under `/icons/`; null when the agent has no logo. */
  icon: string | null;
}

export const DESKTOP_AGENTS: readonly DesktopAgentDefinition[] = catalog.map((entry) => ({
  id: entry.id,
  label: entry.label,
  detail: entry.detail ?? null,
  icon: `/icons/${entry.icon}.svg`,
}));

const definitionsById = new Map(DESKTOP_AGENTS.map((agent) => [agent.id, agent]));

export interface ConnectedDesktopAgent {
  definition: DesktopAgentDefinition;
  organizationId: string | null;
}

export interface DesktopAgentsChipSummary {
  /** Connected agents shown as overlapping icons in the toolbar chip. */
  visible: ConnectedDesktopAgent[];
  /** Count of connected agents that do not fit in the chip. */
  overflow: number;
  /** Tooltip and accessible label naming every connected agent. */
  label: string;
}

export function desktopAgentDefinition(id: string): DesktopAgentDefinition {
  return definitionsById.get(id) ?? { id, label: id, detail: null, icon: null };
}

/**
 * Orders connected agents by catalog order (unknown ids follow) and folds them
 * into the toolbar chip's icon stack and `+N` overflow.
 */
export function desktopAgentsChipSummary(
  connections: readonly DesktopAgentConnection[],
  limit = 2,
): DesktopAgentsChipSummary {
  const byAgent = new Map(connections.map((connection) => [connection.agent, connection]));
  const ordered: ConnectedDesktopAgent[] = [];
  for (const definition of DESKTOP_AGENTS) {
    const connection = byAgent.get(definition.id);
    if (!connection) continue;
    ordered.push({ definition, organizationId: connection.organizationId });
    byAgent.delete(definition.id);
  }
  for (const connection of byAgent.values()) {
    ordered.push({
      definition: desktopAgentDefinition(connection.agent),
      organizationId: connection.organizationId,
    });
  }
  const visible = ordered.slice(0, limit);
  return {
    visible,
    overflow: Math.max(0, ordered.length - visible.length),
    label:
      ordered.length === 0
        ? 'Agents on This Computer'
        : `Agents on This Computer · ${ordered
            .map((agent) =>
              agent.definition.detail
                ? `${agent.definition.label} (${agent.definition.detail})`
                : agent.definition.label,
            )
            .join(', ')}`,
  };
}
