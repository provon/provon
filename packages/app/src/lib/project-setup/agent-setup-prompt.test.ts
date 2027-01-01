import { describe, expect, it } from 'vitest';
import { buildAgentSetupPrompt } from './agent-setup-prompt';

describe('buildAgentSetupPrompt', () => {
  it('binds the setup instructions to the selected project and gateway URL without embedding credentials', () => {
    const prompt = buildAgentSetupPrompt({
      projectId: 'project_123',
      gatewayBaseUrl: 'https://gateway.provon.dev/v1',
    });

    expect(prompt).toContain('Target project: "project_123"');
    expect(prompt).toContain(
      'API base URL (OpenAI-compatible endpoint): https://gateway.provon.dev/v1',
    );
    expect(prompt).toContain('Wait for my confirmation before making any changes');
    expect(prompt).toContain('Do not hard-code it in source files');
    expect(prompt).toContain('install the CLI first');
    expect(prompt).not.toContain('PROVON_API_KEY=');
  });

  it('notes when an API key is already available', () => {
    const prompt = buildAgentSetupPrompt({
      projectId: 'project_123',
      gatewayBaseUrl: 'https://gateway.provon.dev/v1',
      apiKey: 'pk_provon_xxx',
    });

    expect(prompt).toContain('An organization API key is already available');
    expect(prompt).not.toContain('pk_provon_xxx');
  });
});
