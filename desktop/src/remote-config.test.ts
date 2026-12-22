import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildSavedRemote,
  normalizeRemoteUrl,
  parseRemoteArgs,
  production,
  RemoteConfigStore,
  resolveRemote,
} from './remote-config.js';

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'provon-remote-config-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('normalizeRemoteUrl', () => {
  it('normalizes https URLs to their origin', () => {
    expect(
      normalizeRemoteUrl('  https://staging.provon.test/console?tab=1#top  ', 'Workbench URL'),
    ).toBe('https://staging.provon.test');
    expect(normalizeRemoteUrl('https://staging.provon.test:8443/', 'Workbench URL')).toBe(
      'https://staging.provon.test:8443',
    );
  });

  it('allows http only for loopback hosts', () => {
    expect(normalizeRemoteUrl('http://localhost:3000/', 'Workbench URL')).toBe(
      'http://localhost:3000',
    );
    expect(normalizeRemoteUrl('http://127.0.0.1:8787', 'API URL')).toBe('http://127.0.0.1:8787');
    expect(normalizeRemoteUrl('http://[::1]:8787/', 'API URL')).toBe('http://[::1]:8787');
    expect(() => normalizeRemoteUrl('http://staging.provon.test', 'Workbench URL')).toThrow(
      /https/,
    );
  });

  it('rejects credentials, other schemes and empty input', () => {
    expect(() =>
      normalizeRemoteUrl('https://user:secret@staging.provon.test', 'Workbench URL'),
    ).toThrow(/username or password/);
    expect(() => normalizeRemoteUrl('ftp://staging.provon.test', 'Workbench URL')).toThrow(/https/);
    expect(() => normalizeRemoteUrl('not a url', 'Workbench URL')).toThrow(/absolute URL/);
    expect(() => normalizeRemoteUrl('   ', 'Workbench URL')).toThrow(/required/);
  });
});

describe('parseRemoteArgs', () => {
  it('accepts separate and inline flag values', () => {
    expect(
      parseRemoteArgs([
        '/Applications/Provon.app/Contents/MacOS/Provon',
        '--workbench-url',
        'http://localhost:3000/',
        '--api-url=https://api.staging.provon.test',
      ]),
    ).toEqual({
      workbenchUrl: 'http://localhost:3000',
      apiUrl: 'https://api.staging.provon.test',
    });
  });

  it('rejects a flag without a value and an invalid URL', () => {
    expect(() => parseRemoteArgs(['--workbench-url'])).toThrow(/requires a URL value/);
    expect(() =>
      parseRemoteArgs(['--workbench-url', '--api-url=https://api.staging.provon.test']),
    ).toThrow(/requires a URL value/);
    expect(() => parseRemoteArgs(['--api-url=http://staging.provon.test'])).toThrow(/https/);
  });
});

describe('resolveRemote', () => {
  it('falls back to the built-in production origins', () => {
    const resolution = resolveRemote({ argv: [], env: {}, saved: null });
    expect(resolution.origins).toEqual(production);
    expect(resolution.sources).toEqual({ workbench: 'default', api: 'default' });
  });

  it('uses environment variables in packaged builds and implies a same-origin API', () => {
    const resolution = resolveRemote({
      argv: [],
      env: { PROVON_DESKTOP_WORKBENCH_URL: 'http://localhost:3000/' },
      saved: null,
    });
    expect(resolution.origins).toEqual({
      workbench: 'http://localhost:3000',
      api: 'http://localhost:3000',
    });
    expect(resolution.sources).toEqual({ workbench: 'env', api: 'env' });
  });

  it('lets an explicit API URL override the workbench origin', () => {
    const resolution = resolveRemote({
      argv: [],
      env: {
        PROVON_DESKTOP_WORKBENCH_URL: 'https://staging.provon.test',
        PROVON_DESKTOP_API_URL: 'https://api.staging.provon.test',
      },
      saved: null,
    });
    expect(resolution.origins).toEqual({
      workbench: 'https://staging.provon.test',
      api: 'https://api.staging.provon.test',
    });
  });

  it('applies precedence command line > environment > saved settings', () => {
    const saved = {
      workbenchUrl: 'https://saved.provon.test',
      apiUrl: 'https://api.saved.provon.test',
    };
    expect(
      resolveRemote({
        argv: ['--workbench-url=https://cli.provon.test'],
        env: { PROVON_DESKTOP_WORKBENCH_URL: 'https://env.provon.test' },
        saved,
      }).origins,
    ).toEqual({ workbench: 'https://cli.provon.test', api: 'https://cli.provon.test' });

    expect(
      resolveRemote({
        argv: [],
        env: { PROVON_DESKTOP_WORKBENCH_URL: 'https://env.provon.test' },
        saved,
      }).origins,
    ).toEqual({ workbench: 'https://env.provon.test', api: 'https://env.provon.test' });

    expect(resolveRemote({ argv: [], env: {}, saved }).origins).toEqual({
      workbench: 'https://saved.provon.test',
      api: 'https://api.saved.provon.test',
    });
  });

  it('keeps a saved workbench when only the API is overridden at a higher precedence', () => {
    const resolution = resolveRemote({
      argv: ['--api-url=https://api.cli.provon.test'],
      env: {},
      saved: { workbenchUrl: 'https://saved.provon.test', apiUrl: null },
    });
    expect(resolution.origins).toEqual({
      workbench: 'https://saved.provon.test',
      api: 'https://api.cli.provon.test',
    });
  });

  it('rejects invalid environment values and ignores invalid saved values', () => {
    expect(() =>
      resolveRemote({
        argv: [],
        env: { PROVON_DESKTOP_WORKBENCH_URL: 'http://staging.provon.test' },
        saved: null,
      }),
    ).toThrow(/PROVON_DESKTOP_WORKBENCH_URL/);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const resolution = resolveRemote({
        argv: [],
        env: {},
        saved: { workbenchUrl: 'not a url', apiUrl: null },
      });
      expect(resolution.origins).toEqual(production);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('buildSavedRemote', () => {
  it('clears saved overrides when the inputs match the defaults', () => {
    expect(buildSavedRemote({ workbenchUrl: production.workbench, apiUrl: '' })).toEqual({
      saved: { workbenchUrl: null, apiUrl: null },
      origins: production,
    });
    expect(buildSavedRemote({})).toEqual({
      saved: { workbenchUrl: null, apiUrl: null },
      origins: production,
    });
  });

  it('stores only the workbench when the API shares its origin', () => {
    expect(buildSavedRemote({ workbenchUrl: 'https://provon.example.test/', apiUrl: '' })).toEqual({
      saved: { workbenchUrl: 'https://provon.example.test', apiUrl: null },
      origins: {
        workbench: 'https://provon.example.test',
        api: 'https://provon.example.test',
      },
    });
  });

  it('stores a split API override and a default-workbench API override', () => {
    expect(
      buildSavedRemote({
        workbenchUrl: 'https://staging.provon.test',
        apiUrl: 'https://api.staging.provon.test',
      }).saved,
    ).toEqual({
      workbenchUrl: 'https://staging.provon.test',
      apiUrl: 'https://api.staging.provon.test',
    });
    expect(
      buildSavedRemote({
        workbenchUrl: production.workbench,
        apiUrl: 'https://api.staging.provon.test',
      }),
    ).toEqual({
      saved: { workbenchUrl: null, apiUrl: 'https://api.staging.provon.test' },
      origins: { workbench: production.workbench, api: 'https://api.staging.provon.test' },
    });
  });

  it('reports the field label for invalid URLs', () => {
    expect(() => buildSavedRemote({ workbenchUrl: 'http://staging.provon.test' })).toThrow(
      /Workbench URL/,
    );
    expect(() => buildSavedRemote({ apiUrl: 'http://staging.provon.test' })).toThrow(/API URL/);
  });
});

describe('RemoteConfigStore', () => {
  it('round-trips saved settings with owner-only permissions', async () => {
    const dir = await createTempDir();
    const store = new RemoteConfigStore(join(dir, 'nested', 'remote.json'));
    await store.write({ workbenchUrl: 'https://staging.provon.test', apiUrl: null });
    expect(await store.read()).toEqual({
      workbenchUrl: 'https://staging.provon.test',
      apiUrl: null,
    });
    const raw = JSON.parse(await readFile(store.filePath, 'utf8')) as Record<string, unknown>;
    expect(raw).toEqual({ version: 1, workbenchUrl: 'https://staging.provon.test' });
    expect((await stat(store.filePath)).mode & 0o777).toBe(0o600);
  });

  it('deletes the file when both overrides are cleared', async () => {
    const dir = await createTempDir();
    const store = new RemoteConfigStore(join(dir, 'remote.json'));
    await store.write({ workbenchUrl: 'https://staging.provon.test', apiUrl: null });
    await store.write({ workbenchUrl: null, apiUrl: null });
    await expect(readFile(store.filePath, 'utf8')).rejects.toThrow();
    expect(await store.read()).toEqual({ workbenchUrl: null, apiUrl: null });
  });

  it('treats malformed files as unset', async () => {
    const dir = await createTempDir();
    const store = new RemoteConfigStore(join(dir, 'remote.json'));
    await writeFile(store.filePath, '{"version":1,"workbenchUrl":42,"apiUrl":null}', 'utf8');
    expect(await store.read()).toEqual({ workbenchUrl: null, apiUrl: null });
    await writeFile(store.filePath, 'not json', 'utf8');
    expect(await store.read()).toEqual({ workbenchUrl: null, apiUrl: null });
  });
});
