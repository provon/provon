import type { DesktopAgentConnection } from './desktop-host';

export interface DesktopAgentDefinition {
  id: string;
  label: string;
  /** Bundled logo under `/icons/`; null when the agent has no logo. */
  icon: string | null;
}

export const DESKTOP_AGENTS: readonly DesktopAgentDefinition[] = [
  { id: 'claude-code', label: 'Claude Code', icon: '/icons/claudecode.svg' },
  { id: 'codex', label: 'Codex', icon: '/icons/codex.svg' },
  { id: 'cursor', label: 'Cursor', icon: '/icons/cursor.svg' },
  { id: 'opencode', label: 'OpenCode', icon: '/icons/opencode.svg' },
  { id: 'pi', label: 'Pi', icon: '/icons/pi.svg' },
  { id: 'deepseek-harness', label: 'DeepSeek Harness', icon: '/icons/deepseek.svg' },
];

const definitionsById = new Map(DESKTOP_AGENTS.map((agent) => [agent.id, agent]));

export interface ConnectedDesktopAgent {
  definition: DesktopAgentDefinition;
  projectId: string | null;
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
  return definitionsById.get(id) ?? { id, label: id, icon: null };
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
    ordered.push({ definition, projectId: connection.projectId });
    byAgent.delete(definition.id);
  }
  for (const connection of byAgent.values()) {
    ordered.push({
      definition: desktopAgentDefinition(connection.agent),
      projectId: connection.projectId,
    });
  }
  const visible = ordered.slice(0, limit);
  return {
    visible,
    overflow: Math.max(0, ordered.length - visible.length),
    label:
      ordered.length === 0
        ? 'Agents on This Computer'
        : `Agents on This Computer · ${ordered.map((agent) => agent.definition.label).join(', ')}`,
  };
}
