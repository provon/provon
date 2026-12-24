import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface DeviceKeyRecord {
  keyId: string;
  secret: string;
  name: string;
}

export interface AgentConnectionsState {
  version: 1;
  keys: Record<string, DeviceKeyRecord>;
  /** Agents whose integration this app installed; integrations added from a terminal are not tracked here. */
  agents: string[];
  /** Harness profiles this app connected, keyed by agent id. */
  profiles: Record<string, string[]>;
  /** Hook editions this app connected, keyed by agent id. */
  editions: Record<string, string[]>;
}

export function emptyConnectionState(): AgentConnectionsState {
  return { version: 1, keys: {}, agents: [], profiles: {}, editions: {} };
}

/**
 * Device-owned project keys created by the desktop connection flow. Keys are
 * stored so reconnecting or switching projects reuses an existing key instead
 * of creating another same-named credential; the file is owner-only.
 */
export class ConnectionStateStore {
  constructor(readonly filePath: string) {}

  async read(): Promise<AgentConnectionsState> {
    try {
      const raw = await readFile(this.filePath, 'utf8');
      return normalizeState(JSON.parse(raw));
    } catch {
      return emptyConnectionState();
    }
  }

  async write(state: AgentConnectionsState): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const temp = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    await rename(temp, this.filePath);
  }
}

function normalizeState(value: unknown): AgentConnectionsState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyConnectionState();
  const record = value as {
    version?: unknown;
    keys?: unknown;
    agents?: unknown;
    profiles?: unknown;
    editions?: unknown;
  };
  if (record.version !== 1 || !record.keys || typeof record.keys !== 'object') {
    return emptyConnectionState();
  }
  const keys: Record<string, DeviceKeyRecord> = {};
  for (const [projectId, entry] of Object.entries(record.keys as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue;
    const key = entry as Record<string, unknown>;
    if (
      typeof key['keyId'] !== 'string' ||
      typeof key['secret'] !== 'string' ||
      typeof key['name'] !== 'string' ||
      !key['keyId'] ||
      !key['secret']
    ) {
      continue;
    }
    keys[projectId] = {
      keyId: key['keyId'],
      secret: key['secret'],
      name: key['name'],
    };
  }
  const agents = Array.isArray(record.agents)
    ? [
        ...new Set(
          record.agents.filter(
            (agent): agent is string => typeof agent === 'string' && agent.trim().length > 0,
          ),
        ),
      ]
    : [];
  return {
    version: 1,
    keys,
    agents,
    profiles: normalizeSelections(record.profiles),
    editions: normalizeSelections(record.editions),
  };
}

function normalizeSelections(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const selections: [string, string[]][] = [];
  for (const [agent, entries] of Object.entries(value)) {
    if (!agent || !Array.isArray(entries)) continue;
    const names = [
      ...new Set(
        entries.filter(
          (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0,
        ),
      ),
    ];
    if (names.length > 0) selections.push([agent, names]);
  }
  return Object.fromEntries(selections);
}

export interface FileSnapshot {
  path: string;
  content: Buffer | null;
  mode?: number;
}

/** Captures file bytes (and mode) before an install mutates them. */
export async function snapshotFiles(paths: readonly string[]): Promise<FileSnapshot[]> {
  const unique = [...new Set(paths)];
  return Promise.all(
    unique.map(async (path) => {
      try {
        const [content, info] = await Promise.all([readFile(path), stat(path)]);
        return { path, content, mode: info.mode & 0o777 };
      } catch (error) {
        if (isNotFound(error)) return { path, content: null };
        throw error;
      }
    }),
  );
}

/** Restores snapshots in place; files that did not exist before are removed. */
export async function restoreFiles(snapshots: readonly FileSnapshot[]): Promise<void> {
  for (const snapshot of snapshots) {
    if (snapshot.content === null) {
      await rm(snapshot.path, { force: true });
      continue;
    }
    await mkdir(dirname(snapshot.path), { recursive: true });
    await writeFile(snapshot.path, snapshot.content, snapshot.mode ? { mode: snapshot.mode } : {});
  }
}

function isNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
}
