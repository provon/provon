import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  guardTraceCompanionWarnings,
  probeInstalledHookCommands,
  type HookTargetStatus,
} from './installation-status.js';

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
    expect(warnings[0]).toContain('provon setup guard --agent claude-code');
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
                { type: 'command', command: 'true # provon guard evaluate claude preToolUse' },
                { type: 'command', command: 'false # provon guard evaluate claude preToolUse' },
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
