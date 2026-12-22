import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from '../cli.js';

const dirs: string[] = [];
let savedDshHome: string | undefined;
let savedPath: string | undefined;

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-plugin-cli-'));
  dirs.push(dir);
  return dir;
}

function profileDir(home: string, profile: string): string {
  const dir = path.join(home, 'profiles', profile);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function fakeDshBin(): string {
  const bin = tempDir();
  fs.writeFileSync(path.join(bin, 'dsh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return bin;
}

const emptyAuthStore = {
  configPath: () => '/tmp/provon-plugin-test-config.json',
  read: async () => null,
  write: async () => '/tmp/provon-plugin-test-config.json',
  remove: async () => undefined,
};

async function run(args: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(args, {
    stdout: (chunk) => stdout.push(chunk),
    stderr: (chunk) => stderr.push(chunk),
    authStore: emptyAuthStore,
  });
  return { code, stdout: stdout.join(''), stderr: stderr.join('') };
}

beforeEach(() => {
  savedDshHome = process.env.DSH_HOME;
  savedPath = process.env.PATH;
});

afterEach(() => {
  if (savedDshHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = savedDshHome;
  if (savedPath === undefined) delete process.env.PATH;
  else process.env.PATH = savedPath;
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('provon plugin', () => {
  it('installs into the profile named by --dsh-profile even when several exist', async () => {
    const home = tempDir();
    profileDir(home, 'desktop');
    const web = profileDir(home, 'web');
    process.env.DSH_HOME = home;
    process.env.PATH = `${fakeDshBin()}:${savedPath ?? ''}`;

    const result = await run([
      '--profile',
      'default',
      'plugin',
      'install',
      'dsh',
      '--dsh-profile',
      'web',
      '--api-key',
      'sk_test',
      '--api-origin',
      'https://api.provon.dev',
    ]);

    expect(result.code).toBe(0);
    const payload = JSON.parse(result.stdout) as {
      ok: boolean;
      data: { profile: string; installed: boolean; configPath: string };
    };
    expect(payload.ok).toBe(true);
    expect(payload.data.profile).toBe('web');
    expect(payload.data.installed).toBe(true);
    expect(payload.data.configPath).toBe(path.join(web, 'cordis.patch.yml'));
    const patch = fs.readFileSync(payload.data.configPath, 'utf8');
    expect(patch).toContain('apiKey: sk_test');
    expect(patch).toContain('apiOrigin: https://api.provon.dev');
  });

  it('uninstalls from the profile named by --dsh-profile', async () => {
    const home = tempDir();
    const web = profileDir(home, 'web');
    profileDir(home, 'desktop');
    const patch = path.join(web, 'cordis.patch.yml');
    fs.writeFileSync(patch, '- id: provon\n  config:\n    apiKey: sk_test\n');
    process.env.DSH_HOME = home;
    process.env.PATH = `${fakeDshBin()}:${savedPath ?? ''}`;

    const result = await run(['plugin', 'uninstall', 'dsh', '--dsh-profile', 'web']);

    expect(result.code).toBe(0);
    const payload = JSON.parse(result.stdout) as {
      ok: boolean;
      data: { profile: string; removedFromDsh: boolean };
    };
    expect(payload.data).toMatchObject({ profile: 'web', removedFromDsh: true });
    expect(fs.readFileSync(patch, 'utf8')).not.toContain('id: provon');
  });

  it('reports the profile named by --dsh-profile in status', async () => {
    const home = tempDir();
    profileDir(home, 'desktop');
    profileDir(home, 'web');
    process.env.DSH_HOME = home;

    const result = await run(['plugin', 'status', 'dsh', '--dsh-profile', 'web']);

    expect(result.code).toBe(0);
    const payload = JSON.parse(result.stdout) as {
      ok: boolean;
      data: { dsh: { selectedProfile: string; profiles: string[] } };
    };
    expect(payload.data.dsh.selectedProfile).toBe('web');
    expect(payload.data.dsh.profiles).toEqual(['desktop', 'web']);
  });
});
