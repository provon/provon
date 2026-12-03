import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveConfiguredAuthSecret, resolveAuthSecret } from './auth-secret.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('Node runtime auth secret resolution', () => {
  it('uses the configured PROVON_AUTH_SECRET', () => {
    expect(resolveConfiguredAuthSecret({ PROVON_AUTH_SECRET: 'provon-secret' })).toBe(
      'provon-secret',
    );
  });

  it('does not honor the legacy AUTH_SECRET name', () => {
    expect(resolveConfiguredAuthSecret({ AUTH_SECRET: 'legacy' })).toBeNull();
  });

  it('treats blank environment values as missing', () => {
    expect(resolveConfiguredAuthSecret({ PROVON_AUTH_SECRET: '   ' })).toBeNull();
  });

  it('fails closed for node-server build mode when no secret is configured', async () => {
    await expect(
      resolveAuthSecret({
        development: false,
        env: {},
        runtimeDataDir: await tempDir(),
      }),
    ).rejects.toThrow('Missing required config: PROVON_AUTH_SECRET');
  });

  it('generates and reuses a persisted development runtime secret', async () => {
    const runtimeDataDir = await tempDir();

    const first = await resolveAuthSecret({
      development: true,
      env: {},
      runtimeDataDir,
    });
    const second = await resolveAuthSecret({
      development: true,
      env: {},
      runtimeDataDir,
    });

    expect(second).toBe(first);
    await expect(
      readFile(join(runtimeDataDir, 'secrets', 'runtime-auth-secret'), 'utf8'),
    ).resolves.toBe(first);
  });

  it('does not create a persisted secret when an environment secret is configured', async () => {
    const runtimeDataDir = await tempDir();

    const secret = await resolveAuthSecret({
      development: false,
      env: { PROVON_AUTH_SECRET: 'configured-secret' },
      runtimeDataDir,
    });

    expect(secret).toBe('configured-secret');
    await expect(
      readFile(join(runtimeDataDir, 'secrets', 'runtime-auth-secret'), 'utf8'),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'provon-node-auth-secret-'));
  tempDirs.push(dir);
  return dir;
}
