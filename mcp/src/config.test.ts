import { describe, expect, it } from 'vitest';
import { ProvonMcpConfigError, readProvonMcpConfig } from './config.js';

const baseEnv = {
  PROVON_API_KEY: ' sk_test ',
  PROVON_PROJECT_ID: ' prj_123 ',
};

describe('readProvonMcpConfig', () => {
  it('uses the public API default and trims credentials', () => {
    expect(readProvonMcpConfig(baseEnv)).toEqual({
      apiUrl: 'https://api.provon.dev',
      apiKey: 'sk_test',
      projectId: 'prj_123',
      timeoutMs: 30_000,
      writesEnabled: false,
    });
  });

  it('enables write tools only with an explicit flag', () => {
    expect(readProvonMcpConfig(baseEnv).writesEnabled).toBe(false);
    expect(
      readProvonMcpConfig({ ...baseEnv, PROVON_MCP_ENABLE_WRITES: 'true' }).writesEnabled,
    ).toBe(true);
    expect(readProvonMcpConfig({ ...baseEnv, PROVON_MCP_ENABLE_WRITES: '1' }).writesEnabled).toBe(
      true,
    );
    expect(
      readProvonMcpConfig({ ...baseEnv, PROVON_MCP_ENABLE_WRITES: 'false' }).writesEnabled,
    ).toBe(false);
  });

  it('normalizes a trailing slash and a trailing /v1', () => {
    expect(
      readProvonMcpConfig({ ...baseEnv, PROVON_API_URL: 'https://example.test/v1/' }).apiUrl,
    ).toBe('https://example.test');
    expect(
      readProvonMcpConfig({ ...baseEnv, PROVON_API_URL: 'https://example.test/base/v1' }).apiUrl,
    ).toBe('https://example.test/base');
  });

  it('accepts a custom timeout', () => {
    expect(readProvonMcpConfig({ ...baseEnv, PROVON_MCP_TIMEOUT_MS: '1500' }).timeoutMs).toBe(1500);
  });

  it('allows omitting the project id for discovery from a project key', () => {
    expect(readProvonMcpConfig({ PROVON_API_KEY: 'sk_test' }).projectId).toBeNull();
  });

  it('rejects a missing API key', () => {
    expect(() => readProvonMcpConfig({ PROVON_PROJECT_ID: 'prj_123' })).toThrow(
      ProvonMcpConfigError,
    );
    expect(() => readProvonMcpConfig({ PROVON_PROJECT_ID: 'prj_123' })).toThrow(
      'Missing PROVON_API_KEY.',
    );
  });

  it('rejects invalid URLs and timeouts', () => {
    expect(() => readProvonMcpConfig({ ...baseEnv, PROVON_API_URL: 'not-a-url' })).toThrow(
      'PROVON_API_URL must be an absolute http(s) URL.',
    );
    expect(() => readProvonMcpConfig({ ...baseEnv, PROVON_API_URL: 'ftp://example.test' })).toThrow(
      'PROVON_API_URL must be an absolute http(s) URL.',
    );
    expect(() => readProvonMcpConfig({ ...baseEnv, PROVON_MCP_TIMEOUT_MS: '0' })).toThrow(
      'PROVON_MCP_TIMEOUT_MS must be a positive integer.',
    );
  });
});
