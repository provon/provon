import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(__dirname, 'AgentsToolbarChip.svelte'), 'utf8');

describe('AgentsToolbarChip', () => {
  it('previews locally connected agents with the Findings tracker chip pattern', () => {
    expect(source).toContain('<ToolbarChip');
    expect(source).toContain('label="Agents"');
    expect(source).toContain('fitContent');
    expect(source).toContain('desktopAgentsChipSummary');
    expect(source).toContain('summary.visible');
    expect(source).toContain('summary.overflow');
    expect(source).toContain('ring-2 ring-background');
    expect(source).toContain('openAgentManager()');
  });

  it('loads and follows local connections through the desktop bridge', () => {
    expect(source).toContain('host.agentConnections()');
    expect(source).toContain('host.onAgentConnectionsChanged');
    expect(source).toContain('stop?.()');
  });
});
