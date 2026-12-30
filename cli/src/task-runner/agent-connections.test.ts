import { describe, expect, it } from 'vitest';
import type { DshPluginStatus } from '../agent-hooks/dsh-plugin.js';
import type { HookTargetStatus } from '../agent-hooks/installation-status.js';
import { connectedAgentIds } from './agent-connections.js';

function hookStatus(partial: Partial<HookTargetStatus>): HookTargetStatus {
  return {
    agent: 'claude-code',
    target: 'claude',
    presence: 'installed',
    connectable: true,
    guard: { installed: true, path: '/home/test-user/.claude/settings.json' },
    trace: { installed: true, path: '/home/test-user/.claude/settings.json' },
    binding: null,
    editions: [],
    selectedEdition: null,
    ...partial,
  };
}

function dshProfile(
  profile: string,
  overrides: Partial<DshPluginStatus['profileStatuses'][number]> = {},
): DshPluginStatus['profileStatuses'][number] {
  return {
    profile,
    bundleInstalled: true,
    keyConfigured: true,
    apiOrigin: 'http://127.0.0.1:3000',
    projectId: 'project-a',
    mode: 'protect',
    guardFailMode: null,
    configPath: `/home/test-user/.dsh/profiles/${profile}/cordis.patch.yml`,
    manifestPath: `/home/test-user/.dsh/profiles/${profile}/package.json`,
    lockfilePath: `/home/test-user/.dsh/profiles/${profile}/pnpm-lock.yaml`,
    ...overrides,
  };
}

describe('connectedAgentIds', () => {
  it('keeps only installed hook integrations bound to the project', () => {
    const ids = connectedAgentIds('project-a', {
      hooks: () => [
        hookStatus({
          agent: 'claude-code',
          binding: { projectId: 'project-a', apiUrl: 'http://127.0.0.1:3000' },
        }),
        hookStatus({
          agent: 'codex',
          binding: { projectId: 'project-b', apiUrl: 'http://127.0.0.1:3000' },
        }),
        hookStatus({ agent: 'pi', binding: { projectId: 'project-a', apiUrl: null } }),
        hookStatus({
          agent: 'cursor',
          target: 'cursor',
          guard: { installed: false, path: null },
          trace: { installed: false, path: null },
          binding: { projectId: 'project-a', apiUrl: null },
        }),
      ],
      dsh: () => ({ profileStatuses: [] }),
    });

    expect([...ids]).toEqual(['claude-code', 'pi']);
  });

  it('includes DeepSeek Harness only when a profile carries the project plugin', () => {
    const ids = connectedAgentIds('project-a', {
      hooks: () => [],
      dsh: () => ({
        profileStatuses: [
          dshProfile('desktop', { projectId: 'project-b' }),
          dshProfile('headless', { bundleInstalled: false }),
          dshProfile('work', { projectId: 'project-a' }),
        ],
      }),
    });

    expect([...ids]).toEqual(['deepseek-harness']);
  });

  it('ignores a plugin profile whose bundle is not present', () => {
    const ids = connectedAgentIds('project-a', {
      hooks: () => [],
      dsh: () => ({
        profileStatuses: [dshProfile('desktop', { bundleInstalled: false })],
      }),
    });

    expect(ids.size).toBe(0);
  });
});
