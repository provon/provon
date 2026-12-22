import { describe, expect, it } from 'vitest';
import { desktopAgentDefinition, desktopAgentsChipSummary } from './desktop-agents';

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
      icon: null,
    });
  });
});
