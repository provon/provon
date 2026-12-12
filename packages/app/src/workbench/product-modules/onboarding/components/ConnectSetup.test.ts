import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const path = new URL('./ConnectSetup.svelte', import.meta.url);
const source = readFileSync(path, 'utf8');

describe('ConnectSetup', () => {
  it('renders the three integration guides directly with hooks as the default', () => {
    expect(source).toContain('<ProjectSetupGuide');
    expect(source).toContain('defaultGuide="hooks"');
    expect(source).toContain('apiBaseUrl');
    // The old nested agent/manual tab split is gone.
    expect(source).not.toContain('<Tabs.Root');
    expect(source).not.toContain('value="manual"');
  });

  it('keeps secret copying and prompt generation intact', () => {
    expect(source).toContain('navigator.clipboard.writeText(apiKey)');
    expect(source).toContain('buildAgentSetupPrompt({ projectId, gatewayBaseUrl, apiKey })');
    expect(source).toContain('Shown once · included in setup');
    expect(source).toContain('clearTimeout(promptResetTimer)');
    expect(source).toContain('clearTimeout(keyResetTimer)');
  });
});
