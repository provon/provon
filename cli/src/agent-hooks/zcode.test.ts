import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hookInstallationStatuses } from './installation-status.js';
import { installZcodeHooks, uninstallZcodeHooks, zcodeConfigPath } from './zcode.js';

const options = {
  projectId: 'project_z',
  apiKey: 'secret',
  apiUrl: 'https://api.example.test',
};

const dirs: string[] = [];
let previousHome: string | undefined;

beforeEach(() => {
  previousHome = process.env.HOME;
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
});

function tempDir(prefix = 'provon-zcode-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function useIsolatedHome(): {
  home: string;
  cliDir: string;
  configPath: string;
  settingPath: string;
} {
  const home = tempDir('provon-zcode-home-');
  const cliDir = path.join(home, '.zcode', 'cli');
  mkdirSync(cliDir, { recursive: true });
  process.env.HOME = home;
  return {
    home,
    cliDir,
    configPath: path.join(cliDir, 'config.json'),
    settingPath: path.join(cliDir, 'setting.json'),
  };
}

interface ZcodeTestConfig {
  model?: string;
  migrated?: boolean;
  modelStream?: Record<string, unknown>;
  hooks?: {
    enabled?: boolean;
    events?: Record<string, Array<{ hooks?: Array<{ command?: string }> }>>;
  };
}

function readJson(file: string): ZcodeTestConfig {
  return JSON.parse(readFileSync(file, 'utf8')) as ZcodeTestConfig;
}

function hookCommands(config: ZcodeTestConfig): string[] {
  const events = config.hooks?.events ?? {};
  return Object.values(events).flatMap((entries) =>
    entries.flatMap((entry) => (entry.hooks ?? []).map((hook) => String(hook.command ?? ''))),
  );
}

describe('ZCode global config resolution', () => {
  it('writes to setting.json when the zcode-app-cli runtime config already exists', () => {
    const { configPath, settingPath } = useIsolatedHome();
    writeFileSync(settingPath, JSON.stringify({ modelStream: { idleTimeoutMs: 60000 } }));

    expect(zcodeConfigPath()).toBe(settingPath);
    const result = installZcodeHooks(options, 'guard');
    expect(result.hooksPath).toBe(settingPath);
    installZcodeHooks({ ...options, memoryMode: 'inject' }, 'trace');

    expect(existsSync(configPath)).toBe(false);
    const setting = readJson(settingPath);
    expect(setting.modelStream).toEqual({ idleTimeoutMs: 60000 });
    expect(setting.hooks?.enabled).toBe(true);
    expect(hookCommands(setting).some((cmd) => cmd.includes('hook invoke zcode preToolUse'))).toBe(
      true,
    );
    expect(hookCommands(setting).some((cmd) => cmd.includes('hook invoke zcode postToolUse'))).toBe(
      true,
    );

    const zcode = hookInstallationStatuses().find((entry) => entry.target === 'zcode');
    expect(zcode?.guard.installed).toBe(true);
    expect(zcode?.trace.installed).toBe(true);
    expect(zcode?.guard.path).toBe(settingPath);
  });

  it('writes to config.json before first run when setting.json does not exist yet', () => {
    const { configPath, settingPath } = useIsolatedHome();
    writeFileSync(configPath, JSON.stringify({ model: 'test-model' }));

    expect(zcodeConfigPath()).toBe(configPath);
    const result = installZcodeHooks(options, 'guard');
    expect(result.hooksPath).toBe(configPath);

    expect(existsSync(settingPath)).toBe(false);
    const config = readJson(configPath);
    expect(config.model).toBe('test-model');
    expect(hookCommands(config).some((cmd) => cmd.includes('hook invoke zcode preToolUse'))).toBe(
      true,
    );
  });

  it('follows setting.json after first-run migration and uninstalls from both files', () => {
    const { configPath, settingPath } = useIsolatedHome();
    writeFileSync(
      configPath,
      JSON.stringify({
        model: 'test-model',
        hooks: {
          events: { Stop: [{ hooks: [{ type: 'command', command: 'other-tool' }] }] },
        },
      }),
    );
    installZcodeHooks(options, 'guard');
    installZcodeHooks({ ...options, memoryMode: 'inject' }, 'trace');

    // Simulate ZCode's one-time migration: setting.json becomes the runtime
    // file while the old config.json copy is left behind.
    writeFileSync(settingPath, JSON.stringify({ ...readJson(configPath), migrated: true }));

    expect(zcodeConfigPath()).toBe(settingPath);
    const migratedStatus = hookInstallationStatuses().find((entry) => entry.target === 'zcode');
    expect(migratedStatus?.guard.installed).toBe(true);
    expect(migratedStatus?.trace.installed).toBe(true);

    const removedGuard = uninstallZcodeHooks({}, 'guard');
    expect(removedGuard.path).toBe(settingPath);
    expect(removedGuard.existed).toBe(true);
    expect(removedGuard.removed).toBeGreaterThan(0);
    expect(
      hookCommands(readJson(settingPath)).some((cmd) =>
        cmd.includes('hook invoke zcode preToolUse'),
      ),
    ).toBe(false);
    expect(
      hookCommands(readJson(configPath)).some((cmd) =>
        cmd.includes('hook invoke zcode preToolUse'),
      ),
    ).toBe(false);

    const removedTrace = uninstallZcodeHooks({}, 'trace');
    expect(removedTrace.removed).toBeGreaterThan(0);
    for (const file of [settingPath, configPath]) {
      const config = readJson(file);
      expect(hookCommands(config).some((cmd) => cmd.includes('hook invoke zcode'))).toBe(false);
      expect(hookCommands(config)).toContain('other-tool');
    }
    expect(readJson(settingPath).model).toBe('test-model');
    expect(readJson(settingPath).migrated).toBe(true);

    const uninstalledStatus = hookInstallationStatuses().find((entry) => entry.target === 'zcode');
    expect(uninstalledStatus?.guard.installed).toBe(false);
    expect(uninstalledStatus?.trace.installed).toBe(false);
  });

  it('cleans stale Provon hooks from the inactive config.json when reinstalling after migration', () => {
    const { configPath, settingPath } = useIsolatedHome();
    installZcodeHooks(options, 'guard');
    installZcodeHooks({ ...options, memoryMode: 'inject' }, 'trace');

    writeFileSync(settingPath, JSON.stringify({ ...readJson(configPath), migrated: true }));
    installZcodeHooks(options, 'guard');

    expect(zcodeConfigPath()).toBe(settingPath);
    const config = readJson(configPath);
    expect(hookCommands(config).some((cmd) => cmd.includes('hook invoke zcode'))).toBe(false);
    const setting = readJson(settingPath);
    expect(hookCommands(setting).some((cmd) => cmd.includes('hook invoke zcode preToolUse'))).toBe(
      true,
    );
    expect(hookCommands(setting).some((cmd) => cmd.includes('hook invoke zcode postToolUse'))).toBe(
      true,
    );
  });
});

describe('ZCode project config resolution', () => {
  it('keeps .zcode/config.json and existing zcode.json unchanged', () => {
    useIsolatedHome();
    const projectDir = tempDir('provon-zcode-project-');
    const dotConfigDir = path.join(projectDir, '.zcode');
    mkdirSync(dotConfigDir, { recursive: true });
    const dotConfig = path.join(dotConfigDir, 'config.json');
    writeFileSync(dotConfig, JSON.stringify({ model: 'project-model' }));

    expect(zcodeConfigPath(projectDir)).toBe(dotConfig);
    const result = installZcodeHooks({ ...options, projectDir }, 'guard');
    expect(result.hooksPath).toBe(dotConfig);
    expect(
      hookCommands(readJson(dotConfig)).some((cmd) => cmd.includes('hook invoke zcode preToolUse')),
    ).toBe(true);

    const legacyProject = tempDir('provon-zcode-legacy-project-');
    const legacy = path.join(legacyProject, 'zcode.json');
    writeFileSync(legacy, JSON.stringify({ model: 'legacy-model' }));
    expect(zcodeConfigPath(legacyProject)).toBe(legacy);
  });
});
