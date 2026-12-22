import { describe, expect, it } from 'vitest';
import { apiSdkExample, hooksExample } from './example-snippets';

const input = { apiBaseUrl: 'https://guard.self-hosted.example', apiKey: 'pvk_test' };

describe('apiSdkExample', () => {
  it('points the TypeScript SDK at the resolved API origin', () => {
    const code = apiSdkExample('sdk-ts', input);
    expect(code).toContain("baseUrl: 'https://guard.self-hosted.example'");
    expect(code).toContain("apiKey: 'pvk_test'");
  });

  it('points the Python SDK at the resolved API origin', () => {
    const code = apiSdkExample('sdk-python', input);
    expect(code).toContain('base_url="https://guard.self-hosted.example"');
    expect(code).toContain('api_key="pvk_test"');
  });

  it('documents only the official SDKs without direct HTTP calls', () => {
    for (const language of ['sdk-ts', 'sdk-python'] as const) {
      const code = apiSdkExample(language, input);
      expect(code).not.toContain('curl ');
      expect(code).not.toContain('/v1/guard');
    }
  });

  it('uses the placeholder key when no key is available', () => {
    expect(apiSdkExample('sdk-ts', { apiBaseUrl: input.apiBaseUrl })).toContain(
      "apiKey: '<PROVON_API_KEY>'",
    );
  });
});

describe('hooksExample', () => {
  it('saves the selected project API key before installing hooks', () => {
    const code = hooksExample({ projectId: 'project_123', apiKey: 'pvk_test' });
    expect(code).toContain("provon auth token set --api-key 'pvk_test' --project 'project_123'");
    expect(code).toContain('provon hook install');
    expect(code).not.toContain('provon auth login');
  });

  it('shows placeholders when the key is not available', () => {
    const code = hooksExample({ projectId: 'project_123' });
    expect(code).toContain("--api-key '<PROVON_API_KEY>' --project 'project_123'");
  });
});
