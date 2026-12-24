import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentConfigEditions, hasConfigEditions } from './agent-config-editions.js';
import { hookComponentPath } from './agent-paths.js';
import { HOOK_TARGETS, type TargetName } from './install-targets.js';
import type { HookComponent } from './merge.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'provon-agent-paths-'));
  dirs.push(dir);
  return dir;
}

const PATH_ENV_KEYS = [
  'HOME',
  'CODEBUDDY_CONFIG_DIR',
  'QODER_CONFIG_DIR',
  'QWEN_HOME',
  'TRAE_HOME',
  'WORKBUDDY_CONFIG_DIR',
  'COPILOT_HOME',
  'FACTORY_HOME',
  'HERMES_HOME',
  'KIMI_CODE_HOME',
  'MINIMAX_DATA_DIR',
  'MAVIS_DATA_DIR',
  'PI_CODING_AGENT_DIR',
] as const;

function withIsolatedPaths(run: () => void, overrides: Partial<Record<string, string>> = {}): void {
  const previous = new Map<string, string | undefined>();
  for (const key of PATH_ENV_KEYS) {
    previous.set(key, process.env[key]);
    delete process.env[key];
  }
  const home = tempDir();
  process.env.HOME = home;
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) process.env[key] = value;
  }
  try {
    run();
  } finally {
    for (const key of PATH_ENV_KEYS) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function collisions(scope: 'global' | 'project', projectDir?: string): string[] {
  const owners = new Map<string, TargetName>();
  const found: string[] = [];
  for (const target of HOOK_TARGETS) {
    const directories =
      scope === 'global' && hasConfigEditions(target)
        ? agentConfigEditions(target).editions.map(({ configDir }) => configDir)
        : [undefined];
    for (const configDir of directories) {
      for (const component of ['guard', 'trace'] as const satisfies readonly HookComponent[]) {
        const file = hookComponentPath(target, component, projectDir, configDir);
        if (!file) continue;
        const key = path.resolve(file);
        const owner = owners.get(key);
        if (owner && owner !== target) {
          found.push(`${owner} and ${target} both inject ${key}`);
        } else {
          owners.set(key, target);
        }
      }
    }
  }
  return found;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('hook injection path uniqueness', () => {
  it('never maps two targets to the same global file', () => {
    withIsolatedPaths(() => {
      expect(collisions('global')).toEqual([]);
    });
  });

  it('never maps two targets to the same project file', () => {
    withIsolatedPaths(() => {
      const projectDir = tempDir();
      expect(collisions('project', projectDir)).toEqual([]);
    });
  });

  it('keeps Pi and OMP extensions distinct when PI_CODING_AGENT_DIR is shared', () => {
    const sharedAgentDir = tempDir();
    withIsolatedPaths(
      () => {
        expect(collisions('global')).toEqual([]);
        const piGuard = hookComponentPath('pi', 'guard');
        const ompGuard = hookComponentPath('omp', 'guard');
        expect(piGuard).toBe(path.join(sharedAgentDir, 'extensions', 'provon-guard.ts'));
        expect(ompGuard).toBe(path.join(sharedAgentDir, 'extensions', 'provon-omp-guard.ts'));
        expect(piGuard).not.toBe(ompGuard);
      },
      { PI_CODING_AGENT_DIR: sharedAgentDir },
    );
  });

  it('uses the selected Qoder CN directory for global but not project scope', () => {
    const home = tempDir();
    const projectDir = tempDir();
    const cn = path.join(home, '.qoder-cn');
    expect(hookComponentPath('qoder', 'guard', undefined, cn)).toBe(path.join(cn, 'settings.json'));
    expect(hookComponentPath('qoder', 'guard', projectDir, cn)).toBe(
      path.join(projectDir, '.qoder', 'settings.json'),
    );
  });
});
