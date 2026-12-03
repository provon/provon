import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveApiClientOptions } from '../api-client.js';
import { fileAuthStore } from '../auth-store.js';
import { runCli } from '../cli.js';

/** Join captured stdout chunks and parse the CLI JSON envelope. `JSON.parse`
 * yields `unknown`; each call site supplies its expected envelope type argument
 * and backs it with `toMatchObject`/equality assertions, so no `as unknown as`
 * or `never` cast masks a missing field. */
function jsonOutput<T extends Record<string, unknown>>(chunks: string[]): T {
  const parsed: unknown = JSON.parse(chunks.join(''));
  return parsed as T;
}

describe('provon config commands', () => {
  it('advertises the supported config settings', async () => {
    const chunks: string[] = [];
    const code = await runCli(['config', '--help'], {
      stdout: (s) => chunks.push(s),
      stderr: () => undefined,
    });

    const help = chunks.join('');
    expect(code).toBe(0);
    expect(help).toContain('api-url');
    expect(help).not.toContain('base-url');
    expect(help).toContain('otel-url');
    expect(help).not.toContain('project-id');
  });

  it('reads the effective default OTEL URL', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-config-defaults-'));
    const env = { PROVON_CONFIG_FILE: join(tempDir, 'config.json') };
    try {
      const defaultChunks: string[] = [];
      const defaultCode = await runCli(['config', 'get', 'otel-url'], {
        env,
        stdout: (s) => defaultChunks.push(s),
        stderr: () => undefined,
      });
      expect(defaultCode).toBe(0);
      expect(jsonOutput<{ data: { value: string } }>(defaultChunks).data.value).toBe(
        'https://otel.provon.dev/v1',
      );

      const setCode = await runCli(['config', 'set', 'api-url', 'http://127.0.0.1:3000'], {
        env,
        stdout: () => undefined,
        stderr: () => undefined,
      });
      expect(setCode).toBe(0);

      const inferredChunks: string[] = [];
      const inferredCode = await runCli(['config', 'get', 'otel-url'], {
        env,
        stdout: (s) => inferredChunks.push(s),
        stderr: () => undefined,
      });
      expect(inferredCode).toBe(0);
      expect(jsonOutput<{ data: { value: string } }>(inferredChunks).data.value).toBe(
        'http://127.0.0.1:3000/v1',
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('sets and reads supported local endpoint settings', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-config-'));
    const configPath = join(tempDir, 'config.json');
    const env = { PROVON_CONFIG_FILE: configPath };
    try {
      const apiUrlCode = await runCli(['config', 'set', 'api-url', 'https://api.example.test/'], {
        env,
        stdout: () => undefined,
        stderr: () => undefined,
      });
      expect(apiUrlCode).toBe(0);

      const otelUrlCode = await runCli(
        ['config', 'set', 'otel-url', 'https://otel.example.test/v1/'],
        {
          env,
          stdout: () => undefined,
          stderr: () => undefined,
        },
      );
      expect(otelUrlCode).toBe(0);

      const authCode = await runCli(['auth', 'token', 'set', '--api-key', 'sk_config_test'], {
        env,
        stdout: () => undefined,
        stderr: () => undefined,
      });
      expect(authCode).toBe(0);

      const chunks: string[] = [];
      const getCode = await runCli(['config', 'get', 'otel-url'], {
        env,
        stdout: (s) => chunks.push(s),
        stderr: () => undefined,
      });
      expect(getCode).toBe(0);
      expect(jsonOutput<{ data: { key: string; value: string } }>(chunks).data).toMatchObject({
        key: 'otel-url',
        value: 'https://otel.example.test/v1',
      });

      expect(JSON.parse(await readFile(configPath, 'utf8'))).toMatchObject({
        profiles: {
          default: {
            apiUrl: 'https://api.example.test',
            otelUrl: 'https://otel.example.test/v1',
            credential: {
              type: 'project_api_key',
              apiKey: 'sk_config_test',
            },
          },
        },
      });

      const profileOptions = await resolveApiClientOptions({
        env,
        fetchImpl: fetch,
        authStore: fileAuthStore,
      });
      expect(profileOptions.otlpTracesUrl).toBe('https://otel.example.test/v1/traces');

      const envOptions = await resolveApiClientOptions({
        env: { ...env, PROVON_OTEL_URL: 'https://override.example.test/otlp' },
        fetchImpl: fetch,
        authStore: fileAuthStore,
      });
      expect(envOptions.otlpTracesUrl).toBe('https://override.example.test/otlp/traces');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects project-id as an unsupported config setting', async () => {
    const chunks: string[] = [];
    const code = await runCli(['config', 'set', 'project-id', 'project_not_allowed'], {
      env: {},
      stdout: () => undefined,
      stderr: (s) => chunks.push(s),
    });

    expect(code).toBe(6);
    expect(jsonOutput(chunks)).toMatchObject({
      ok: false,
      error: {
        code: 'config.unsupported_setting',
        details: {
          setting: 'project-id',
          supportedSettings: ['api-url', 'otel-url'],
        },
      },
    });
  });
});
