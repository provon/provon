import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Paths written by the retired local-server desktop build. The hosted client
 * never reads them; they hold a local database, local-owner secrets and a CLI
 * profile with a project key, so they are removed on startup instead of
 * lingering in the app data directory after an upgrade.
 */
const LEGACY_LOCAL_SERVER_ENTRIES = [
  'data',
  'secrets',
  'cli',
  'logs',
  'runtime-state.json',
  'desktop-settings.json',
  'window-state.json',
] as const;

export async function removeLegacyLocalServerData(userDataDir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(userDataDir);
  } catch {
    return;
  }
  const targets: string[] = [...LEGACY_LOCAL_SERVER_ENTRIES];
  for (const name of names) {
    // The local-server build left zero-byte temp files beside its settings.
    if (name.startsWith('desktop-settings.json.') && name.endsWith('.tmp')) targets.push(name);
  }
  await Promise.all(
    targets.map((entry) => rm(join(userDataDir, entry), { recursive: true, force: true })),
  );
}
