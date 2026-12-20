import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

/**
 * Persisted reconciliation state for one workspace MEMORY.md. It lives outside
 * the repository (under the Provon data dir) so tombstones and the previous
 * fingerprint set never pollute the committed document or git history.
 */
export interface MemorySyncState {
  /** Fingerprints present in MEMORY.md after the last successful sync. */
  lastFileFingerprints: string[];
  /** Fingerprints the user removed; never pull these back. */
  tombstones: string[];
  lastSyncAt: number | null;
  /** True when the project key lacks memory:write (push is skipped). */
  pushForbidden: boolean;
  lastError: string | null;
}

export function emptyMemorySyncState(): MemorySyncState {
  return {
    lastFileFingerprints: [],
    tombstones: [],
    lastSyncAt: null,
    pushForbidden: false,
    lastError: null,
  };
}

/** Stable per-document state path keyed by the absolute MEMORY.md path. */
export function memorySyncStatePath(dataDir: string, filePath: string): string {
  const key = createHash('sha1').update(path.resolve(filePath)).digest('hex').slice(0, 16);
  return path.join(dataDir, 'memory-sync', `${key}.json`);
}

export class JsonMemorySyncStateStore {
  constructor(private readonly file: string) {}

  async load(): Promise<MemorySyncState> {
    try {
      const raw = await readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<MemorySyncState>;
      const fallback = emptyMemorySyncState();
      return {
        ...fallback,
        ...parsed,
        lastFileFingerprints: Array.isArray(parsed.lastFileFingerprints)
          ? parsed.lastFileFingerprints.filter((x): x is string => typeof x === 'string')
          : [],
        tombstones: Array.isArray(parsed.tombstones)
          ? parsed.tombstones.filter((x): x is string => typeof x === 'string')
          : [],
      };
    } catch {
      // Missing or unreadable/corrupt state: start empty. The next sync
      // rebuilds fingerprints and tombstones; a read failure must not block.
      return emptyMemorySyncState();
    }
  }

  async save(state: MemorySyncState): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp-${process.pid}`;
    await writeFile(temp, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
    await rename(temp, this.file);
  }
}
