import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AGENT_CATALOG } from '@provon/agent-catalog';
import { DESKTOP_AGENTS, desktopAgentDefinition, desktopAgentsChipSummary } from './desktop-agents';

describe('DESKTOP_AGENTS', () => {
  it('projects every catalog agent with a bundled icon', () => {
    expect(DESKTOP_AGENTS.map(({ id, label, detail }) => ({ id, label, detail }))).toEqual(
      AGENT_CATALOG.map((entry) => ({
        id: entry.id,
        label: entry.label,
        detail: entry.detail ?? null,
      })),
    );
    for (const agent of DESKTOP_AGENTS) {
      expect(agent.icon).not.toBeNull();
      const iconPath = fileURLToPath(new URL(`../../static${agent.icon}`, import.meta.url));
      expect(existsSync(iconPath), `${agent.id} icon ${agent.icon}`).toBe(true);
    }
  });
});

describe('desktopAgentsChipSummary', () => {
  it('shows up to two connected agents in catalog order and folds the rest into overflow', () => {
    const summary = desktopAgentsChipSummary([
      { agent: 'deepseek-harness', projectId: 'p1' },
      { agent: 'claude-code', projectId: 'p1' },
      { agent: 'codex', projectId: 'p2' },
    ]);

    expect(summary.visible.map((agent) => agent.definition.id)).toEqual(['claude-code', 'codex']);
    expect(summary.overflow).toBe(1);
    expect(summary.label).toBe('Agents on This Computer · Claude Code, Codex, DeepSeek Harness');
  });

  it('qualifies same-engine products in the tooltip', () => {
    const summary = desktopAgentsChipSummary([
      { agent: 'codebuddy', projectId: 'p1' },
      { agent: 'workbuddy', projectId: 'p1' },
    ]);
    expect(summary.label).toBe(
      'Agents on This Computer · CodeBuddy (CLI), WorkBuddy (Desktop app)',
    );
  });

  it('keeps the neutral label when nothing is connected', () => {
    const summary = desktopAgentsChipSummary([]);
    expect(summary.visible).toEqual([]);
    expect(summary.overflow).toBe(0);
    expect(summary.label).toBe('Agents on This Computer');
  });

  it('falls back to the raw id for unknown agents', () => {
    expect(desktopAgentDefinition('future-agent')).toEqual({
      id: 'future-agent',
      label: 'future-agent',
      detail: null,
      icon: null,
    });
  });

  it('uses the shared catalog names and qualifiers for same-engine products', () => {
    expect(desktopAgentDefinition('codebuddy')).toMatchObject({
      label: 'CodeBuddy',
      detail: 'CLI',
    });
    expect(desktopAgentDefinition('workbuddy')).toMatchObject({
      label: 'WorkBuddy',
      detail: 'Desktop app',
    });
    expect(desktopAgentDefinition('qoder')).toMatchObject({ label: 'Qoder', detail: null });
  });
});
