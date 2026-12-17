import { describe, expect, it } from 'vitest';
import { guardTraceCompanionWarnings, type HookTargetStatus } from './installation-status.js';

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
