import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const path = new URL('./ConnectSetup.svelte', import.meta.url);
const source = readFileSync(path, 'utf8');

describe('ConnectSetup', () => {
  it('embeds the desktop agent manager scoped to the onboarding organization', () => {
    expect(source).toContain("import DesktopConnectSetup from './DesktopConnectSetup.svelte'");
    expect(source).toContain('const desktopAgentManager = desktopHost?.agentManager ?? null;');
    expect(source).toContain('{#if desktopAgentManager}');
    expect(source).toContain(
      '<DesktopConnectSetup {organizationId} manager={desktopAgentManager} />',
    );
  });

  it('keeps terminal and API key setup under a discovery below the embedded manager', () => {
    expect(source).toContain('<details class="group terminal-setup">');
    expect(source).toContain('Install from the terminal or use an API key');
    expect(source.indexOf('<DesktopConnectSetup')).toBeLessThan(source.indexOf('<details'));
    expect(source.indexOf('<details')).toBeLessThan(source.indexOf('{@render setupPanel()}'));
    expect(source.match(/\{@render setupPanel\(\)\}/g)).toHaveLength(2);
  });

  it('renders the shared three-guide setup for browsers and the setup popover', () => {
    expect(source).toContain('<ProjectSetupGuide');
    expect(source).toContain('defaultGuide="hooks"');
    expect(source).toContain('apiBaseUrl');
    // The desktop action belongs to the hooks guide only; rendering it here too duplicates it.
    expect(source).not.toContain('<DesktopAgentAction');
    // The old nested agent/manual tab split is gone.
    expect(source).not.toContain('<Tabs.Root');
    expect(source).not.toContain('value="manual"');
    expect(source).toContain('{#if !desktopHost}');
  });

  it('keeps secret copying and prompt generation intact', () => {
    expect(source).toContain('navigator.clipboard.writeText(effectiveApiKey)');
    expect(source).toContain(
      'buildAgentSetupPrompt({ projectId, gatewayBaseUrl, apiKey: effectiveApiKey })',
    );
    expect(source).toContain('Shown once · included in setup');
    expect(source).toContain('clearTimeout(promptResetTimer)');
    expect(source).toContain('clearTimeout(keyResetTimer)');
  });

  it('offers an inline replacement when the one-time key is no longer available', () => {
    expect(source).toContain('API key not shown');
    expect(source).toContain('createProjectApiKey');
    expect(source).toContain('onApiKeyCreated');
  });

  it('keeps the agents entry in the post-onboarding setup guide', () => {
    const guide = readFileSync(
      new URL('./project-setup/ProjectSetupGuide.svelte', import.meta.url),
      'utf8',
    );
    expect(guide).toContain('getDesktopHost');
    expect(guide.indexOf('<DesktopAgentAction')).toBeGreaterThan(-1);
    expect(guide.indexOf('<DesktopAgentAction')).toBeLessThan(guide.indexOf('<CodeExamplePanel'));
  });
});
