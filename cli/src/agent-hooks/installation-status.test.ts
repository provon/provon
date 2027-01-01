import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  guardTraceCompanionWarnings,
  hookInstallationStatuses,
  probeInstalledHookCommands,
  type HookTargetStatus,
} from './installation-status.js';
import { installAntigravityHooks } from './antigravity.js';
import {
  installQwenHooks,
  installQoderHooks,
  installTraeHooks,
  installWorkbuddyHooks,
} from './claude-format-hosts.js';
import { installClaudeHooks } from './claude.js';
import { installCopilotHooks } from './copilot.js';
import { installDroidHooks } from './droid.js';
import { installHermesHooks } from './hermes.js';
import { installKimiHooks } from './kimi.js';
import { installMinimaxHooks } from './minimax.js';
import { installOmpHooks } from './omp.js';
import { installPiHooks } from './pi.js';
import { installZcodeHooks } from './zcode.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function status(partial: Partial<HookTargetStatus>): HookTargetStatus {
  return {
    agent: 'claude-code',
    target: 'claude',
    presence: 'installed',
    connectable: true,
    guard: { installed: false, path: null },
    trace: { installed: false, path: null },
    binding: null,
    editions: [],
    selectedEdition: null,
    ...partial,
  };
}

describe('guardTraceCompanionWarnings', () => {
  it('warns for a guard-only agent with a reinstall guidance', () => {
    const warnings = guardTraceCompanionWarnings([
      status({
        guard: { installed: true, path: '/x/settings.json' },
        trace: { installed: false, path: '/x/settings.json' },
      }),
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('claude-code');
    expect(warnings[0]).toContain('provon hook install --agent claude-code');
  });

  it('stays silent when both components are installed', () => {
    expect(
      guardTraceCompanionWarnings([
        status({
          guard: { installed: true, path: '/x' },
          trace: { installed: true, path: '/x' },
        }),
      ]),
    ).toEqual([]);
  });

  it('does not warn when guard is absent', () => {
    expect(
      guardTraceCompanionWarnings([status({ trace: { installed: true, path: '/x' } })]),
    ).toEqual([]);
  });

  it('excludes dsh because the CLI does not install its trace component', () => {
    const warnings = guardTraceCompanionWarnings([
      status({
        agent: 'deepseek-harness',
        target: 'dsh',
        guard: { installed: true, path: '/dsh/plugin.mjs' },
        trace: { installed: false, path: '/dsh/plugin.mjs' },
      }),
    ]);
    expect(warnings).toEqual([]);
  });
});

describe('generated plugin status', () => {
  it('recognizes real Pi guard and trace extensions by their own markers', () => {
    const projectDir = mkdtempSync(path.join(tmpdir(), 'provon-pi-status-'));
    dirs.push(projectDir);
    installPiHooks(
      { projectDir, organizationId: 'org-p', apiKey: 'k', apiUrl: 'https://api.example.test' },
      'guard',
    );
    installPiHooks(
      { projectDir, organizationId: 'org-p', apiKey: 'k', apiUrl: 'https://api.example.test' },
      'trace',
    );

    const pi = hookInstallationStatuses(projectDir).find((entry) => entry.target === 'pi');
    expect(pi?.guard.installed).toBe(true);
    expect(pi?.trace.installed).toBe(true);
    expect(pi?.binding).toEqual({ orgId: 'org-p', apiUrl: 'https://api.example.test' });
  });

  it('reports the project actually baked into shared JSON hook configs', () => {
    const projectDir = mkdtempSync(path.join(tmpdir(), 'provon-claude-status-'));
    dirs.push(projectDir);
    installClaudeHooks(
      { projectDir, organizationId: 'org-a', apiKey: 'secret', apiUrl: 'https://api.example.test' },
      'guard',
    );

    const claude = hookInstallationStatuses(projectDir).find((entry) => entry.target === 'claude');
    expect(claude?.guard.installed).toBe(true);
    expect(claude?.binding).toEqual({
      orgId: 'org-a',
      apiUrl: 'https://api.example.test',
    });
    expect(JSON.stringify(claude?.binding)).not.toContain('secret');
  });

  it('leaves binding empty when no Provon hook is installed', () => {
    const projectDir = mkdtempSync(path.join(tmpdir(), 'provon-empty-status-'));
    dirs.push(projectDir);
    for (const entry of hookInstallationStatuses(projectDir)) {
      expect(entry.binding).toBeNull();
    }
  });
});

describe('probeInstalledHookCommands', () => {
  it('reports whether stored commands start under a minimal PATH', () => {
    if (process.platform === 'win32') return;
    const projectDir = mkdtempSync(path.join(tmpdir(), 'provon-probe-'));
    dirs.push(projectDir);
    const settingsPath = path.join(projectDir, '.claude', 'settings.json');
    mkdirSync(path.dirname(settingsPath), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: '*',
              hooks: [
                { type: 'command', command: 'true # provon hook invoke claude preToolUse' },
                { type: 'command', command: 'false # provon hook invoke claude preToolUse' },
              ],
            },
          ],
        },
      }),
    );

    const health = probeInstalledHookCommands(projectDir);
    const guard = health.filter((entry) => entry.component === 'guard');
    expect(guard).toHaveLength(2);
    expect(guard.map((entry) => entry.ok).sort()).toEqual([false, true]);
  });
});

describe('additional host installation status', () => {
  it('reports component state and baked bindings across new hook layouts', () => {
    const projectDir = mkdtempSync(path.join(tmpdir(), 'provon-new-hosts-status-'));
    dirs.push(projectDir);
    const opts = {
      projectDir,
      organizationId: 'org-n',
      apiKey: 'secret',
      apiUrl: 'https://api.example.test',
    };
    installQwenHooks(opts, 'guard');
    installDroidHooks(opts, 'trace');
    installQoderHooks(opts, 'trace');
    installAntigravityHooks(opts, 'trace');
    installCopilotHooks(opts, 'guard');
    installOmpHooks(opts, 'trace');

    const byTarget = new Map(
      hookInstallationStatuses(projectDir).map((entry) => [entry.target, entry]),
    );
    expect(byTarget.get('qwen')?.guard.installed).toBe(true);
    expect(byTarget.get('qwen')?.trace.installed).toBe(false);
    expect(byTarget.get('droid')?.trace.installed).toBe(true);
    expect(byTarget.get('qoder')?.trace.installed).toBe(true);
    expect(byTarget.get('antigravity')?.trace.installed).toBe(true);
    expect(byTarget.get('copilot')?.guard.installed).toBe(true);
    expect(byTarget.get('omp')?.trace.installed).toBe(true);
    for (const target of ['qwen', 'droid', 'qoder', 'antigravity', 'copilot', 'omp'] as const) {
      expect(byTarget.get(target)?.binding).toEqual({
        orgId: 'org-n',
        apiUrl: 'https://api.example.test',
      });
    }
  });

  it('reports Hermes, Kimi, ZCode, and MiniMax status and bindings', () => {
    const projectDir = mkdtempSync(path.join(tmpdir(), 'provon-four-hosts-status-'));
    const hermesHome = mkdtempSync(path.join(tmpdir(), 'provon-hermes-home-'));
    const kimiHome = mkdtempSync(path.join(tmpdir(), 'provon-kimi-home-'));
    dirs.push(projectDir, hermesHome, kimiHome);
    const previousHermes = process.env.HERMES_HOME;
    const previousKimi = process.env.KIMI_CODE_HOME;
    process.env.HERMES_HOME = hermesHome;
    process.env.KIMI_CODE_HOME = kimiHome;
    try {
      const opts = {
        organizationId: 'org-f',
        apiKey: 'secret',
        apiUrl: 'https://api.example.test',
      };
      installHermesHooks(opts, 'guard');
      installHermesHooks(opts, 'trace');
      installKimiHooks(opts, 'trace');
      installZcodeHooks({ ...opts, projectDir }, 'guard');
      installMinimaxHooks({ ...opts, projectDir, memoryMode: 'off' }, 'trace');

      const global = new Map(hookInstallationStatuses().map((entry) => [entry.target, entry]));
      const local = new Map(
        hookInstallationStatuses(projectDir).map((entry) => [entry.target, entry]),
      );
      const byTarget = new Map([
        ['hermes', global.get('hermes')],
        ['kimi', global.get('kimi')],
        ['zcode', local.get('zcode')],
        ['minimax', local.get('minimax')],
      ]);
      expect(local.get('hermes')?.guard).toEqual({ installed: false, path: null });
      expect(local.get('kimi')?.trace).toEqual({ installed: false, path: null });
      expect(byTarget.get('hermes')?.guard.installed).toBe(true);
      expect(byTarget.get('hermes')?.trace.installed).toBe(true);
      expect(byTarget.get('kimi')?.guard.installed).toBe(false);
      expect(byTarget.get('kimi')?.trace.installed).toBe(true);
      expect(byTarget.get('zcode')?.guard.installed).toBe(true);
      expect(byTarget.get('minimax')?.trace.installed).toBe(true);
      for (const target of ['hermes', 'kimi', 'zcode', 'minimax']) {
        expect(byTarget.get(target)?.binding).toEqual({
          orgId: 'org-f',
          apiUrl: 'https://api.example.test',
        });
      }
    } finally {
      if (previousHermes === undefined) delete process.env.HERMES_HOME;
      else process.env.HERMES_HOME = previousHermes;
      if (previousKimi === undefined) delete process.env.KIMI_CODE_HOME;
      else process.env.KIMI_CODE_HOME = previousKimi;
    }
  });

  it('reports TRAE and WorkBuddy status and bindings', () => {
    const projectDir = mkdtempSync(path.join(tmpdir(), 'provon-trae-workbuddy-status-'));
    const traeHome = mkdtempSync(path.join(tmpdir(), 'provon-trae-home-'));
    const workbuddyHome = mkdtempSync(path.join(tmpdir(), 'provon-workbuddy-home-'));
    dirs.push(projectDir, traeHome, workbuddyHome);
    const previousTrae = process.env.TRAE_HOME;
    const previousWorkbuddy = process.env.WORKBUDDY_CONFIG_DIR;
    process.env.TRAE_HOME = traeHome;
    process.env.WORKBUDDY_CONFIG_DIR = workbuddyHome;
    try {
      const opts = {
        organizationId: 'org-tw',
        apiKey: 'secret',
        apiUrl: 'https://api.example.test',
      };
      installTraeHooks({ ...opts, projectDir }, 'guard');
      installWorkbuddyHooks({ ...opts, projectDir }, 'trace');
      const byTarget = new Map(
        hookInstallationStatuses(projectDir).map((entry) => [entry.target, entry]),
      );
      expect(byTarget.get('trae')?.guard.installed).toBe(true);
      expect(byTarget.get('workbuddy')?.trace.installed).toBe(true);
      for (const target of ['trae', 'workbuddy'] as const) {
        expect(byTarget.get(target)?.binding).toEqual({
          orgId: 'org-tw',
          apiUrl: 'https://api.example.test',
        });
      }
    } finally {
      if (previousTrae === undefined) delete process.env.TRAE_HOME;
      else process.env.TRAE_HOME = previousTrae;
      if (previousWorkbuddy === undefined) delete process.env.WORKBUDDY_CONFIG_DIR;
      else process.env.WORKBUDDY_CONFIG_DIR = previousWorkbuddy;
    }
  });

  it('orders connected and detected targets first while keeping catalog order', () => {
    const projectDir = mkdtempSync(path.join(tmpdir(), 'provon-order-project-'));
    const home = mkdtempSync(path.join(tmpdir(), 'provon-order-home-'));
    dirs.push(projectDir, home);
    const previousHome = process.env.HOME;
    const previousPath = process.env.PATH;
    // This ordering test uses only the fixture's config footprint, not the Mac's real apps.
    const platform = vi.spyOn(os, 'platform').mockReturnValue('linux');
    process.env.HOME = home;
    process.env.PATH = path.join(home, 'bin');
    try {
      mkdirSync(path.join(home, '.codex'), { recursive: true });
      installQwenHooks(
        {
          projectDir,
          organizationId: 'org-order',
          apiKey: 'k',
          apiUrl: 'https://api.example.test',
        },
        'trace',
      );
      mkdirSync(path.join(projectDir, '.claude'), { recursive: true });
      writeFileSync(
        path.join(projectDir, '.claude', 'settings.json'),
        JSON.stringify({
          hooks: {
            PreToolUse: [
              {
                matcher: '*',
                hooks: [{ type: 'command', command: 'provon hook invoke claude preToolUse' }],
              },
            ],
          },
        }),
      );

      const statuses = hookInstallationStatuses(projectDir);
      expect(statuses.slice(0, 3).map((entry) => entry.target)).toEqual([
        'qwen',
        'claude',
        'codex',
      ]);
      expect(statuses[2]?.presence).toBe('config-only');
      expect(
        statuses
          .slice(3)
          .every((entry) => entry.presence !== 'installed' && !entry.guard.installed),
      ).toBe(true);
    } finally {
      platform.mockRestore();
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
  });
});
