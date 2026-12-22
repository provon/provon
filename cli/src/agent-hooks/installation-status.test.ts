import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  guardTraceCompanionWarnings,
  hookInstallationStatuses,
  probeInstalledHookCommands,
  type HookTargetStatus,
} from './installation-status.js';
import { installClaudeHooks } from './claude.js';
import { installPiHooks } from './pi.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function status(partial: Partial<HookTargetStatus>): HookTargetStatus {
  return {
    agent: 'claude-code',
    target: 'claude',
    detected: true,
    guard: { installed: false, path: null },
    trace: { installed: false, path: null },
    binding: null,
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
      { projectDir, projectId: 'p', apiKey: 'k', apiUrl: 'https://api.example.test' },
      'guard',
    );
    installPiHooks(
      { projectDir, projectId: 'p', apiKey: 'k', apiUrl: 'https://api.example.test' },
      'trace',
    );

    const pi = hookInstallationStatuses(projectDir).find((entry) => entry.target === 'pi');
    expect(pi?.guard.installed).toBe(true);
    expect(pi?.trace.installed).toBe(true);
    expect(pi?.binding).toEqual({ projectId: 'p', apiUrl: 'https://api.example.test' });
  });

  it('reports the project actually baked into shared JSON hook configs', () => {
    const projectDir = mkdtempSync(path.join(tmpdir(), 'provon-claude-status-'));
    dirs.push(projectDir);
    installClaudeHooks(
      { projectDir, projectId: 'project_a', apiKey: 'secret', apiUrl: 'https://api.example.test' },
      'guard',
    );

    const claude = hookInstallationStatuses(projectDir).find((entry) => entry.target === 'claude');
    expect(claude?.guard.installed).toBe(true);
    expect(claude?.binding).toEqual({
      projectId: 'project_a',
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
