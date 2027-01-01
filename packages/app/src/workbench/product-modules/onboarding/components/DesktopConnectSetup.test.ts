import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const path = new URL('./DesktopConnectSetup.svelte', import.meta.url);
const source = readFileSync(path, 'utf8');

describe('DesktopConnectSetup', () => {
  it('leads with the embedded agent list bound to the onboarding organization', () => {
    expect(source).toContain(
      "import AgentConnectionsPanel from '$lib/desktop-agents/AgentConnectionsPanel.svelte'",
    );
    expect(source).toContain('organizationId: string;');
    expect(source).toContain('new AgentManagerModel(manager, organizationId)');
    expect(source).toContain('<AgentConnectionsPanel {model} variant="embedded" />');
    expect(source).not.toContain('ProjectSetupGuide');
    expect(source).not.toContain('DesktopAgentAction');
  });

  it('leaves terminal and API key setup to the parent disclosure', () => {
    expect(source).not.toContain('<details');
    expect(source).not.toContain('Install from the terminal');
    expect(source).not.toContain('setupPanel');
    expect(source).not.toContain('CodeExamplePanel');
  });
});
