import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_CATALOG } from '../../packages/agent-catalog/src/catalog.js';
import { verifyPackagedAgentCatalog } from './packaged-agent-catalog.mjs';

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }));

const spawn = vi.mocked(spawnSync);
const bundle = resolve('output', 'Provon.app');
const hookIds = AGENT_CATALOG.filter(({ integration }) => integration === 'hook').map(
  ({ id }) => id,
);

function reply(stdout: string, status = 0) {
  spawn.mockReturnValueOnce({ pid: 77, output: [], stdout, stderr: '', status, signal: null });
}

function hookStatus(ids: readonly string[]) {
  reply(JSON.stringify({ ok: true, data: { agents: ids.map((agent) => ({ agent })) } }));
}

beforeEach(() => spawn.mockReset());

describe('packaged macOS agent catalog', () => {
  it('runs the packaged CLI against the source catalog, independent of detection and row order', async () => {
    hookStatus(hookIds.toReversed());
    reply(JSON.stringify({ ok: true, data: { dsh: {} } }));

    await expect(verifyPackagedAgentCatalog(bundle)).resolves.toEqual({
      hookCount: hookIds.length,
      pluginCount: 1,
    });

    const executable = join(bundle, 'Contents/MacOS/Provon');
    const cli = join(bundle, 'Contents/Resources/cli/dist/bin.js');
    const home = spawn.mock.calls[0]?.[2]?.cwd;
    expect(typeof home).toBe('string');
    expect(spawn).toHaveBeenNthCalledWith(
      1,
      executable,
      [cli, 'hook', 'status'],
      expect.objectContaining({
        cwd: home,
        env: {
          HOME: home,
          ELECTRON_RUN_AS_NODE: '1',
          PATH: '/usr/bin:/bin',
          PROVON_CONFIG_FILE: join(String(home), 'provon.json'),
        },
        timeout: expect.any(Number),
      }),
    );
    expect(spawn).toHaveBeenNthCalledWith(
      2,
      executable,
      [cli, 'plugin', 'status', 'dsh'],
      expect.objectContaining({ cwd: home }),
    );
    expect(existsSync(String(home))).toBe(false);
  });

  it('rejects same-count stale catalogs with missing, unexpected and duplicate IDs', async () => {
    hookStatus([...hookIds.slice(2), 'legacy-agent', hookIds[2]!]);

    await expect(verifyPackagedAgentCatalog(bundle)).rejects.toThrow(
      `missing: ${hookIds.slice(0, 2).sort().join(', ')}; unexpected: legacy-agent; duplicate: ${hookIds[2]}`,
    );
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['not JSON', 'did not return valid JSON'],
    ['{"ok":false,"data":{"agents":[]}}', 'successful status envelope'],
    ['{"ok":true,"data":{"agents":{}}}', 'data.agents as an array'],
    ['{"ok":true,"data":{"agents":[{"agent":""}]}}', 'invalid agent ID at data.agents[0]'],
  ])('rejects malformed hook status %s', async (stdout, error) => {
    reply(stdout);
    await expect(verifyPackagedAgentCatalog(bundle)).rejects.toThrow(error);
  });

  it('rejects a packaged CLI command that exits nonzero', async () => {
    reply('', 3);
    await expect(verifyPackagedAgentCatalog(bundle)).rejects.toThrow(
      'provon hook status failed (exit 3)',
    );
  });

  it('requires the DSH plugin status in addition to the complete hook catalog', async () => {
    hookStatus(hookIds);
    reply(JSON.stringify({ ok: true, data: { dsh: [] } }));

    await expect(verifyPackagedAgentCatalog(bundle)).rejects.toThrow(
      'provon plugin status dsh did not return data.dsh as an object',
    );
  });
});
