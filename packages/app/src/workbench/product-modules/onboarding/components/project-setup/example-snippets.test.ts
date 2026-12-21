import { describe, expect, it } from 'vitest';
import { apiSdkExample } from './example-snippets';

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
