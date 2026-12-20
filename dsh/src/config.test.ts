import { describe, expect, it } from 'vitest';
import { resolveConfig, type Config } from './config.js';

const base: Config = {
  apiOrigin: '',
  apiKey: '',
  apiKeyEnv: '',
  projectId: '',
  mode: 'observe',
  guardEnabled: true,
  traceEnabled: true,
  traceContent: 'full',
  guardFailMode: 'open',
  guardTimeoutMs: 3000,
  flushIntervalMs: 2000,
  spoolDir: '',
  workbenchUrl: '',
  memoryMode: 'inject',
  memoryFile: 'MEMORY.md',
};

describe('resolveConfig', () => {
  it('applies defaults and normalizes the API origin', () => {
    const resolved = resolveConfig(base, { DSH_HOME: '/tmp/dsh-test' });
    expect(resolved.apiOrigin).toBe('https://api.provon.dev');
    expect(resolved.otelOrigin).toBe('https://otel.provon.dev/v1');
    expect(resolved.spoolDir).toBe('/tmp/dsh-test/provon/spool');
    expect(resolved.workbenchUrl).toBe('https://api.provon.dev');
    expect(resolved.mode).toBe('observe');
    expect(resolved.apiKey).toBeUndefined();
  });

  it('defaults the mode to protect when omitted', () => {
    const resolved = resolveConfig({ ...base, mode: undefined } as unknown as Config, {
      DSH_HOME: '/tmp/dsh-test',
    });
    expect(resolved.mode).toBe('protect');
  });

  it('reads the key from the configured environment variable', () => {
    const resolved = resolveConfig(
      { ...base, apiKeyEnv: 'MY_PROVON_KEY' },
      { MY_PROVON_KEY: '  secret  ', DSH_HOME: '/tmp/dsh-test' },
    );
    expect(resolved.apiKey).toBe('secret');
  });

  it('prefers an explicit key and strips a trailing /v1', () => {
    const resolved = resolveConfig(
      { ...base, apiKey: 'explicit', apiOrigin: 'http://127.0.0.1:3000/v1' },
      { PROVON_API_KEY: 'from-env' },
    );
    expect(resolved.apiKey).toBe('explicit');
    expect(resolved.apiOrigin).toBe('http://127.0.0.1:3000');
  });

  it('keeps an explicit workbench URL', () => {
    const resolved = resolveConfig({ ...base, workbenchUrl: 'http://127.0.0.1:3000/' }, {});
    expect(resolved.workbenchUrl).toBe('http://127.0.0.1:3000/');
  });

  it('accepts a separate OTLP origin for split-domain deployments', () => {
    const plain = resolveConfig({ ...base, otelOrigin: 'https://otel.example' }, {});
    expect(plain.otelOrigin).toBe('https://otel.example/v1');
    const versioned = resolveConfig({ ...base, otelOrigin: 'https://otel.example/v1/' }, {});
    expect(versioned.otelOrigin).toBe('https://otel.example/v1');
  });

  it('defaults memory to inject and honors an explicit off', () => {
    expect(
      resolveConfig({ ...base, memoryMode: undefined } as unknown as Config, {}).memoryMode,
    ).toBe('inject');
    expect(resolveConfig({ ...base, memoryMode: 'inject' }, {}).memoryMode).toBe('inject');
    expect(resolveConfig({ ...base, memoryMode: 'off' }, {}).memoryMode).toBe('off');
    expect(resolveConfig({ ...base, memoryFile: '  ' }, {}).memoryFile).toBe('MEMORY.md');
  });
});
