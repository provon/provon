import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const path = new URL('./ConnectSetup.svelte', import.meta.url);
const source = readFileSync(path, 'utf8');

describe('ConnectSetup', () => {
  it('defaults to the agent and keeps manual setup in a separate accessible tab', () => {
    expect(source).toContain('<Tabs.Root value="agent"');
    expect(source).toContain('<Tabs.Trigger value="agent"');
    expect(source).toContain('<Tabs.Trigger value="manual"');
    expect(source).toContain('<Tabs.Content value="agent"');
    expect(source).toContain('<Tabs.Content value="manual"');
    expect(source).toContain('defaultGuide="hooks"');
  });

  it('keeps secret copying and prompt generation intact', () => {
    expect(source).toContain('navigator.clipboard.writeText(apiKey)');
    expect(source).toContain('buildAgentSetupPrompt({ projectId, gatewayBaseUrl, apiKey })');
    expect(source).toContain('Shown once · included in setup');
    expect(source).toContain('clearTimeout(promptResetTimer)');
    expect(source).toContain('clearTimeout(keyResetTimer)');
  });
});
