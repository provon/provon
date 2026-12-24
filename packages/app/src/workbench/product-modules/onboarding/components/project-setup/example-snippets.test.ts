import { describe, expect, it } from 'vitest';
import {
  apiSdkExample,
  dshExample,
  highlightLanguageForApiSdk,
  hooksExample,
} from './example-snippets';

const input = { apiBaseUrl: 'https://guard.self-hosted.example', apiKey: 'pvk_test' };

describe('apiSdkExample', () => {
  it('points the TypeScript SDK at the resolved API origin', () => {
    const code = apiSdkExample('sdk-ts', input);
    expect(code).toContain("baseUrl: 'https://guard.self-hosted.example'");
    expect(code).toContain("apiKey: 'pvk_test'");
    expect(code).toContain("kind: 'native_tool'");
  });

  it('points the Python SDK at the resolved API origin', () => {
    const code = apiSdkExample('sdk-python', input);
    expect(code).toContain('base_url="https://guard.self-hosted.example"');
    expect(code).toContain('api_key="pvk_test"');
    expect(code).toContain('kind="native_tool"');
  });

  it('points the Go SDK at the resolved API origin and enforces the verdict', () => {
    const code = apiSdkExample('sdk-go', input);
    expect(code).toContain('provon.WithBaseURL("https://guard.self-hosted.example")');
    expect(code).toContain('"pvk_test"');
    expect(code).toContain('KindNativeTool');
    expect(code).toContain('OnFailure: provon.FailureClosed');
    expect(code).toContain('!verdict.Allowed');
  });

  it('selects a highlighter for each SDK language', () => {
    expect(highlightLanguageForApiSdk('sdk-ts')).toBe('javascript');
    expect(highlightLanguageForApiSdk('sdk-python')).toBe('python');
    expect(highlightLanguageForApiSdk('sdk-go')).toBe('go');
  });

  it('documents only the official SDKs without direct HTTP calls', () => {
    for (const language of ['sdk-ts', 'sdk-python', 'sdk-go'] as const) {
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
  it('points the CLI at the workbench API origin and saves the project key', () => {
    const code = hooksExample({
      projectId: 'project_123',
      apiBaseUrl: 'http://127.0.0.1:3000',
      apiKey: 'pvk_test',
    });
    expect(code).toContain("provon config set api-url 'http://127.0.0.1:3000'");
    expect(code).toContain("provon auth token set --api-key 'pvk_test' --project 'project_123'");
    expect(code).toContain('provon hook install');
    expect(code).not.toContain('provon auth login');
  });

  it('shows placeholders when the key is not available', () => {
    const code = hooksExample({
      projectId: 'project_123',
      apiBaseUrl: 'https://api.demo.provon.dev',
    });
    expect(code).toContain("--api-key '<PROVON_API_KEY>' --project 'project_123'");
  });
});

describe('dshExample', () => {
  it('passes the resolved API origin to the dsh plugin install', () => {
    const code = dshExample({ apiBaseUrl: 'https://api.demo.provon.dev', apiKey: 'pvk_test' });
    expect(code).toContain(
      "provon plugin install dsh --api-key 'pvk_test' --api-origin 'https://api.demo.provon.dev'",
    );
  });

  it('uses the placeholder key when no key is available', () => {
    const code = dshExample({ apiBaseUrl: 'https://api.provon.dev' });
    expect(code).toContain("--api-key '<PROVON_API_KEY>'");
  });
});
