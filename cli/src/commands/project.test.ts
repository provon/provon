import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../cli.js';

describe('provon project commands', () => {
  it('changes project context independently from the stored credential', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-project-'));
    const configPath = join(tempDir, 'config.json');
    const env = { PROVON_CONFIG_FILE: configPath };
    try {
      await runCli(['auth', 'token', 'set', '--api-key', 'sk_project_context'], {
        env,
        stdout: () => undefined,
        stderr: () => undefined,
      });
      const code = await runCli(['project', 'use', 'project_2'], {
        env,
        fetch: async () =>
          Response.json([
            {
              id: 'project_2',
              name: 'Project 2',
              organizationId: 'org_1',
              role: 'MEMBER',
            },
          ]),
        stdout: () => undefined,
        stderr: () => undefined,
      });

      expect(code).toBe(0);
      expect(JSON.parse(await readFile(configPath, 'utf8'))).toMatchObject({
        profiles: {
          default: {
            projectId: 'project_2',
            credential: {
              type: 'project_api_key',
              apiKey: 'sk_project_context',
            },
          },
        },
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
