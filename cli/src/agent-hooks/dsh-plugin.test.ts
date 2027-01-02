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
    expect(written).not.toContain('projectId:');
    expect(written).toContain('mode: protect');
    expect(fs.readFileSync(result.backup!, 'utf8')).toContain('# user comment');

    // Second write merges rather than duplicates the entry.
    writeDshPluginConfig('web', { guardFailMode: 'closed' });
    const again = fs.readFileSync(patch, 'utf8');
    expect(again.match(/id: provon/g)).toHaveLength(1);
    expect(again).toContain('guardFailMode: closed');
    expect(again).toContain('apiKey: sk_secret');
    expect(again).not.toContain('projectId:');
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
      organizationId: 'org-a',
      packageSpec: '@provon/dsh',
      runner: run,
    });

    expect(run).toHaveBeenCalledWith(['plugin', '--profile', 'web', 'add', '@provon/dsh']);
    expect(result.installed).toBe(true);
    expect(result.profile).toBe('web');
    expect(result.keyConfigured).toBe(true);
    const patch = fs.readFileSync(path.join(home, 'profiles', 'web', 'cordis.patch.yml'), 'utf8');
    expect(patch).toContain('sk_test');
    expect(patch).not.toContain('projectId:');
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

  it('explains when no dsh profile exists instead of running dsh without --profile', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    const run = runnerWith(() => ({ status: 0 }));
    expect(() => installDshPlugin({ runner: run })).toThrow(
      /No DeepSeek Harness profile was found/,
    );
    expect(run).not.toHaveBeenCalled();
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
  it('runs the dsh plugin remove command and clears the Provon config', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    const dir = profileDir(home, 'web');
    const patch = path.join(dir, 'cordis.patch.yml');
    fs.writeFileSync(
      patch,
      '- id: other\n  config:\n    keep: true\n- id: provon\n  config:\n    apiKey: sk_secret_value\n',
    );
    const run = runnerWith(() => ({ status: 0 }));

    const result = uninstallDshPlugin({ profile: 'web', runner: run });

    expect(run).toHaveBeenCalledWith(['plugin', '--profile', 'web', 'remove', '@provon/dsh']);
    expect(result.removedFromDsh).toBe(true);
    expect(result).not.toHaveProperty('legacyCleanup');
    const written = fs.readFileSync(patch, 'utf8');
    expect(written).not.toContain('id: provon');
    expect(written).not.toContain('sk_secret_value');
    expect(written).toContain('id: other');
  });

  it('removes a residual profile node_modules package after dsh plugin remove', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    const dir = profileDir(home, 'desktop');
    const installed = path.join(dir, 'node_modules', '@provon', 'dsh');
    fs.mkdirSync(installed, { recursive: true });
    fs.writeFileSync(path.join(installed, 'package.json'), JSON.stringify({ name: '@provon/dsh' }));
    const run = runnerWith(() => ({ status: 0 }));

    const result = uninstallDshPlugin({ profile: 'desktop', runner: run });

    expect(result.removedFromDsh).toBe(true);
    expect(fs.existsSync(installed)).toBe(false);
  });
});

describe('dshPluginStatus', () => {
  it('is not connectable until a dsh profile exists', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    const status = dshPluginStatus();
    expect(status.profiles).toEqual([]);
    expect(status.connectable).toBe(false);
  });

  it('reports config/key booleans without exposing the secret', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    const dir = profileDir(home, 'web');
    fs.writeFileSync(
      path.join(dir, 'cordis.patch.yml'),
      '- id: provon\n  config:\n    apiKey: sk_secret_value\n    orgId: org-a\n    mode: protect\n',
    );
    const status = dshPluginStatus({ profile: 'web' });
    expect(status.presence).not.toBe('not-found');
    expect(status.connectable).toBe(status.cliAvailable);
    expect(status.selectedProfile).toBe('web');
    expect(status.keyConfigured).toBe(true);
    expect(status.orgId).toBe('org-a');
    expect(status.mode).toBe('protect');
    expect(status.profileStatuses).toEqual([
      expect.objectContaining({
        profile: 'web',
        orgId: 'org-a',
        configPath: path.join(dir, 'cordis.patch.yml'),
        manifestPath: path.join(dir, 'package.json'),
      }),
    ]);
    expect(JSON.stringify(status)).not.toContain('sk_secret_value');
  });

  it('reports every profile when several exist', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    const web = profileDir(home, 'web');
    const desktop = profileDir(home, 'desktop');
    fs.writeFileSync(
      path.join(web, 'package.json'),
      JSON.stringify({ dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@provon/dsh'] } } }),
    );
    fs.writeFileSync(
      path.join(web, 'cordis.patch.yml'),
      '- id: provon\n  config:\n    apiKey: sk_secret_value\n    orgId: org-a\n',
    );
    fs.writeFileSync(
      path.join(desktop, 'package.json'),
      JSON.stringify({ dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }),
    );

    const status = dshPluginStatus();

    expect(status.presence).not.toBe('not-found');
    expect(status.profiles).toEqual(['desktop', 'web']);
    expect(status.selectedProfile).toBeNull();
    expect(status.bundleInstalled).toBe(false);
    expect(status.profileStatuses).toEqual([
      expect.objectContaining({ profile: 'desktop', bundleInstalled: false, orgId: null }),
      expect.objectContaining({
        profile: 'web',
        bundleInstalled: true,
        orgId: 'org-a',
      }),
    ]);
  });

  it('resolves each profile key through its own apiKeyEnv like dsh does', () => {
    const home = tempHome();
    process.env.DSH_HOME = home;
    const web = profileDir(home, 'web');
    const desktop = profileDir(home, 'desktop');
    fs.writeFileSync(
      path.join(web, 'cordis.patch.yml'),
      '- id: provon\n  config:\n    apiKeyEnv: PROVON_WEB_KEY\n',
    );
    fs.writeFileSync(
      path.join(desktop, 'cordis.patch.yml'),
      '- id: provon\n  config:\n    apiKeyEnv: PROVON_DESKTOP_KEY\n',
    );
    const previousWebKey = process.env.PROVON_WEB_KEY;
    const previousDesktopKey = process.env.PROVON_DESKTOP_KEY;
    process.env.PROVON_WEB_KEY = 'sk_web';
    delete process.env.PROVON_DESKTOP_KEY;
    try {
      const status = dshPluginStatus();
      expect(status.profileStatuses).toEqual([
        expect.objectContaining({ profile: 'desktop', keyConfigured: false }),
        expect.objectContaining({ profile: 'web', keyConfigured: true }),
      ]);
    } finally {
      if (previousWebKey === undefined) delete process.env.PROVON_WEB_KEY;
      else process.env.PROVON_WEB_KEY = previousWebKey;
      if (previousDesktopKey === undefined) delete process.env.PROVON_DESKTOP_KEY;
      else process.env.PROVON_DESKTOP_KEY = previousDesktopKey;
    }
  });
});
