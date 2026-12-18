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

  it('keeps the curl example on the same origin with the guard path', () => {
    const code = apiSdkExample('curl', input);
    expect(code).toContain('https://guard.self-hosted.example/v1/guard');
    expect(code).not.toContain('"stage"');
  });

  it('uses the placeholder key when no key is available', () => {
    expect(apiSdkExample('sdk-ts', { apiBaseUrl: input.apiBaseUrl })).toContain(
      "apiKey: '<PROVON_API_KEY>'",
    );
  });
});
