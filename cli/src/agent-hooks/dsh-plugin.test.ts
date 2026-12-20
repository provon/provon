import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  dshPluginStatus,
  installDshPlugin,
  resolveDshProfile,
  uninstallDshPlugin,
  writeDshPluginConfig,
  type DshRunner,
} from './dsh-plugin.js';

const dirs: string[] = [];
let previousDshHome: string | undefined;

function tempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-dsh-plugin-'));
  dirs.push(dir);
  return dir;
}

function profileDir(home: string, profile: string): string {
  const dir = path.join(home, 'profiles', profile);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function runnerWith(
  handler: (args: string[]) => { status?: number; stdout?: string; stderr?: string },
) {
  return vi.fn<DshRunner>((args) => {
    const result = handler(args);
    return {
      status: result.status ?? 0,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    };
  });
}

beforeEach(() => {
  previousDshHome = process.env.DSH_HOME;
});

afterEach(() => {
  if (previousDshHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousDshHome;
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('resolveDshProfile', () => {
  it('selects the sole profile without an explicit flag', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    profileDir(home, 'web');
    expect(resolveDshProfile()).toEqual({ profile: 'web', profiles: ['web'] });
  });

  it('returns null profile when no profiles exist (dsh default)', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    expect(resolveDshProfile()).toEqual({ profile: null, profiles: [] });
  });

  it('prefers an explicit profile even with several present', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    profileDir(home, 'web');
    profileDir(home, 'desktop');
    expect(resolveDshProfile('desktop').profile).toBe('desktop');
  });
});

describe('writeDshPluginConfig', () => {
  it('merges the provon config entry and backs up an existing patch', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    const dir = profileDir(home, 'web');
    const patch = path.join(dir, 'cordis.patch.yml');
    fs.writeFileSync(patch, '# user comment\n[]\n');

    const result = writeDshPluginConfig('web', {
      apiKey: 'sk_secret',
      apiOrigin: 'https://api.example',
      mode: 'protect',
    });

    expect(result.backup).toBeTruthy();
    const written = fs.readFileSync(patch, 'utf8');
    expect(written).toContain('id: provon');
    expect(written).toContain('apiKey: sk_secret');
    expect(written).toContain('apiOrigin: https://api.example');
    expect(written).toContain('mode: protect');
    expect(fs.readFileSync(result.backup!, 'utf8')).toContain('# user comment');

    // Second write merges rather than duplicates the entry.
    writeDshPluginConfig('web', { guardFailMode: 'closed' });
    const again = fs.readFileSync(patch, 'utf8');
    expect(again.match(/id: provon/g)).toHaveLength(1);
    expect(again).toContain('guardFailMode: closed');
    expect(again).toContain('apiKey: sk_secret');
  });
});

describe('installDshPlugin', () => {
  it('runs the official add command, writes config and reports key state', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    profileDir(home, 'web');
    const run = runnerWith(() => ({ status: 0, stdout: 'added' }));

    const result = installDshPlugin({
      profile: 'web',
      apiKey: 'sk_test',
      apiOrigin: 'https://api.provon.dev',
      runner: run,
    });

    expect(run).toHaveBeenCalledWith(['plugin', '--profile', 'web', 'add', '@provon/dsh']);
    expect(result.installed).toBe(true);
    expect(result.profile).toBe('web');
    expect(result.keyConfigured).toBe(true);
    expect(
      fs.readFileSync(path.join(home, 'profiles', 'web', 'cordis.patch.yml'), 'utf8'),
    ).toContain('sk_test');
  });

  it('persists the selected memoryMode through the install path', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    profileDir(home, 'web');
    const run = runnerWith(() => ({ status: 0 }));

    installDshPlugin({ profile: 'web', memoryMode: 'inject', runner: run });

    const patch = fs.readFileSync(path.join(home, 'profiles', 'web', 'cordis.patch.yml'), 'utf8');
    expect(patch).toMatch(/memoryMode:\s*inject/);
  });

  it('requires an explicit profile when several exist', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    profileDir(home, 'web');
    profileDir(home, 'desktop');
    expect(() => installDshPlugin({ runner: runnerWith(() => ({ status: 0 })) })).toThrow(
      /Multiple dsh profiles/,
    );
  });

  it('throws with command output when add fails', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    profileDir(home, 'web');
    const run = runnerWith(() => ({ status: 1, stderr: 'boom' }));
    expect(() => installDshPlugin({ profile: 'web', runner: run })).toThrow(
      /install_failed|failed/,
    );
  });

  it('warns about the key when none is resolvable', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    profileDir(home, 'web');
    const previousKey = process.env.PROVON_API_KEY;
    delete process.env.PROVON_API_KEY;
    try {
      const result = installDshPlugin({
        profile: 'web',
        runner: runnerWith(() => ({ status: 0 })),
      });
      expect(result.keyConfigured).toBe(false);
      expect(result.warnings.some((w) => w.includes('Settings → Plugins → Provon'))).toBe(true);
    } finally {
      if (previousKey !== undefined) process.env.PROVON_API_KEY = previousKey;
    }
  });
});

describe('uninstallDshPlugin', () => {
  it('runs the dsh plugin remove command for the profile', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    profileDir(home, 'web');
    const run = runnerWith(() => ({ status: 0 }));

    const result = uninstallDshPlugin({ profile: 'web', runner: run });

    expect(run).toHaveBeenCalledWith(['plugin', '--profile', 'web', 'remove', '@provon/dsh']);
    expect(result.removedFromDsh).toBe(true);
    expect(result).not.toHaveProperty('legacyCleanup');
  });
});

describe('dshPluginStatus', () => {
  it('reports config/key booleans without exposing the secret', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    const dir = profileDir(home, 'web');
    fs.writeFileSync(
      path.join(dir, 'cordis.patch.yml'),
      '- id: provon\n  config:\n    apiKey: sk_secret_value\n    mode: protect\n',
    );
    const status = dshPluginStatus({ profile: 'web' });
    expect(status.selectedProfile).toBe('web');
    expect(status.keyConfigured).toBe(true);
    expect(status.mode).toBe('protect');
    expect(JSON.stringify(status)).not.toContain('sk_secret_value');
  });
});
