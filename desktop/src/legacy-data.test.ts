import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { removeLegacyLocalServerData } from './legacy-data.js';

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('removeLegacyLocalServerData', () => {
  it('removes local-server data, secrets, CLI profile and logs while keeping hosted-client state', async () => {
    const root = await mkdtemp(join(tmpdir(), 'provon-desktop-legacy-'));
    roots.push(root);
    for (const dir of [
      'data',
      'secrets',
      'cli',
      'logs',
      'cloud-cli/bin',
      'Partitions/provon-cloud',
    ]) {
      await mkdir(join(root, dir), { recursive: true });
    }
    for (const file of [
      'data/meta.db',
      'secrets/local-owner-password',
      'cli/config.json',
      'logs/server.log',
      'runtime-state.json',
      'desktop-settings.json',
      'desktop-settings.json.12247.tmp',
      'window-state.json',
      'window-bounds.json',
      'agent-connections.json',
      'cloud-cli/bin/provon',
    ]) {
      await writeFile(join(root, file), 'x');
    }

    await removeLegacyLocalServerData(root);

    for (const entry of [
      'data',
      'secrets',
      'cli',
      'logs',
      'runtime-state.json',
      'desktop-settings.json',
      'desktop-settings.json.12247.tmp',
      'window-state.json',
    ]) {
      expect(existsSync(join(root, entry)), entry).toBe(false);
    }
    for (const entry of [
      'window-bounds.json',
      'agent-connections.json',
      'cloud-cli/bin/provon',
      'Partitions/provon-cloud',
    ]) {
      expect(existsSync(join(root, entry)), entry).toBe(true);
    }
  });

  it('ignores a missing data directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'provon-desktop-legacy-'));
    roots.push(root);
    await expect(removeLegacyLocalServerData(join(root, 'absent'))).resolves.toBeUndefined();
  });
});
