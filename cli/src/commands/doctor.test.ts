import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runCli } from '../cli.js';
import type { AuthStore } from '../auth-store.js';

const testAuthStore: AuthStore = {
  configPath: () => '/tmp/provon-test-config.json',
  read: async () => null,
  write: async () => '/tmp/provon-test-config.json',
  remove: async () => undefined,
};

const BASE = ['--api-key', 'sk_cli', '--project', 'project_1'];

function parse(chunks: string[]): Record<string, unknown> {
  return JSON.parse(chunks.join('')) as Record<string, unknown>;
}

describe('provon doctor', () => {
  it('reports API reachability and project access', async () => {
    const chunks: string[] = [];
    const code = await runCli([...BASE, 'doctor'], {
      env: {},
      authStore: testAuthStore,
      fetch: async () => Response.json([{ id: 'project_1', name: 'Demo', role: 'OWNER' }]),
      stdout: (chunk) => chunks.push(chunk),
      stderr: () => undefined,
    });

    expect(code).toBe(0);
    expect(parse(chunks)).toMatchObject({
      ok: true,
      data: {
        api: { reachable: true },
        project: { id: 'project_1', accessible: true, role: 'OWNER' },
      },
    });
  });

  it('fails when the API cannot be reached', async () => {
    const chunks: string[] = [];
    const code = await runCli([...BASE, 'doctor'], {
      env: {},
      authStore: testAuthStore,
      fetch: async () => {
        throw new Error('connection refused');
      },
      stdout: () => undefined,
      stderr: (chunk) => chunks.push(chunk),
    });

    expect(code).toBe(7);
    expect(parse(chunks)).toMatchObject({
      ok: false,
      error: { code: 'doctor.api_unreachable' },
    });
  });

  it('suggests the canonical claude-code agent id when a Claude hook fails the probe', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'provon-doctor-home-'));
    const previousHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const claudeDir = path.join(home, '.claude');
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(
        path.join(claudeDir, 'settings.json'),
        JSON.stringify({
          hooks: {
            PreToolUse: [
              {
                matcher: '*',
                hooks: [
                  {
                    type: 'command',
                    command: 'false # provon guard evaluate claude preToolUse',
                  },
                ],
              },
            ],
          },
        }),
      );

      const chunks: string[] = [];
      const code = await runCli([...BASE, 'doctor'], {
        env: {},
        authStore: testAuthStore,
        fetch: async () => Response.json([{ id: 'project_1', name: 'Demo', role: 'OWNER' }]),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      });

      expect(code).toBe(0);
      const output = chunks.join('');
      expect(output).toContain('--agent claude-code');
      expect(output).not.toContain('--agent claude`');
    } finally {
      process.env.HOME = previousHome;
      rmSync(home, { recursive: true, force: true });
    }
  });
});
