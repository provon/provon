import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const path = new URL('./ConnectSetup.svelte', import.meta.url);
const source = readFileSync(path, 'utf8');

describe('ConnectSetup', () => {
  it('renders the three integration guides directly with hooks as the default', () => {
    expect(source).toContain('<ProjectSetupGuide');
    expect(source).toContain('defaultGuide="hooks"');
    expect(source).toContain('apiBaseUrl');
    // The desktop action belongs to the hooks guide only; rendering it here too duplicates it.
    expect(source).not.toContain('<DesktopAgentAction');
    // The old nested agent/manual tab split is gone.
    expect(source).not.toContain('<Tabs.Root');
    expect(source).not.toContain('value="manual"');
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

  it('leads with the desktop agent manager inside the desktop app', () => {
    const guide = readFileSync(
      new URL('./project-setup/ProjectSetupGuide.svelte', import.meta.url),
      'utf8',
    );
    expect(source).toContain('getDesktopHost');
    expect(source).toContain('{#if !desktopHost}');
    expect(guide).toContain('getDesktopHost');
    expect(guide.indexOf('<DesktopAgentAction')).toBeGreaterThan(-1);
    expect(guide.indexOf('<DesktopAgentAction')).toBeLessThan(guide.indexOf('<CodeExamplePanel'));
  });
});
