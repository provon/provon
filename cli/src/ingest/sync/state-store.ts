import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface SyncStateFileRecord {
  path: string;
  contentHash: string;
  size: number;
  mtimeMs: number;
  uploadedAtMs: number;
  eventCount: number;
  traceId: string | null;
}

export interface SyncState {
  version: 1;
  sourceKey: string;
  files: Record<string, SyncStateFileRecord>;
}

export interface SyncStateStore {
  path: string;
  read(): Promise<SyncState>;
  write(state: SyncState): Promise<void>;
}

export interface SyncStateStoreInput {
  env: Record<string, string | undefined>;
  sourcePath: string;
  apiUrl: string;
  projectId?: string;
  profile?: string;
}

export function createSyncStateStore(input: SyncStateStoreInput): SyncStateStore {
  const sourceKey = syncSourceKey(input);
  const path = join(syncStateRoot(input.env), `${sourceKey}.json`);
  return {
    path,
    async read() {
      try {
        const raw = await readFile(path, 'utf8');
        return normalizeSyncState(JSON.parse(raw), sourceKey);
      } catch {
        return emptySyncState(sourceKey);
      }
    },
    async write(state) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    },
  };
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

function syncSourceKey(input: SyncStateStoreInput): string {
  return sha256Hex(
    JSON.stringify({
      format: 'provon-sync-v1',
      sourcePath: input.sourcePath,
      apiUrl: input.apiUrl,
      projectId: input.projectId ?? null,
      profile: input.profile ?? null,
    }),
  ).slice(0, 32);
}

function syncStateRoot(env: Record<string, string | undefined>): string {
  const explicit = optionalString(env['PROVON_SYNC_STATE_DIR']);
  if (explicit) return explicit;
  const xdg = optionalString(env['XDG_STATE_HOME']);
  if (xdg) return join(xdg, 'provon', 'sync');
  return join(homedir(), '.local', 'state', 'provon', 'sync');
}

function emptySyncState(sourceKey: string): SyncState {
  return { version: 1, sourceKey, files: {} };
}

function normalizeSyncState(value: unknown, sourceKey: string): SyncState {
  if (!value || typeof value !== 'object') return emptySyncState(sourceKey);
  const record = value as Record<string, unknown>;
  if (record.version !== 1 || record.sourceKey !== sourceKey) return emptySyncState(sourceKey);
  return {
    version: 1,
    sourceKey,
    files: normalizeFileRecords(record.files),
  };
}

function normalizeFileRecords(value: unknown): Record<string, SyncStateFileRecord> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, SyncStateFileRecord> = {};
  for (const [path, raw] of Object.entries(value as Record<string, unknown>)) {
    const record = normalizeFileRecord(path, raw);
    if (record) out[path] = record;
  }
  return out;
}

function normalizeFileRecord(path: string, value: unknown): SyncStateFileRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const contentHash = stringField(record.contentHash);
  const size = numberField(record.size);
  const mtimeMs = numberField(record.mtimeMs);
  const uploadedAtMs = numberField(record.uploadedAtMs);
  const eventCount = numberField(record.eventCount);
  if (!contentHash || size === null || mtimeMs === null || uploadedAtMs === null) return null;
  return {
    path,
    contentHash,
    size,
    mtimeMs,
    uploadedAtMs,
    eventCount: eventCount ?? 0,
    traceId: stringField(record.traceId),
  };
}

function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function numberField(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}
