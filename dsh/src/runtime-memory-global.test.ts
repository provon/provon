import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memoryFingerprint } from '@provon/memory';
import { ProvonRuntime } from './runtime.js';
import type { Config } from './config.js';

const dirs: string[] = [];
const servers: Server[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'provon-global-mem-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
  );
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

interface MockState {
  rows: Array<{ id: string; fingerprint: string; kind: string; content: string }>;
  deletedIds: string[];
  tombstonedFps: string[];
  syncBodies: unknown[];
  deleteStatus?: number;
}

function startMock(state: MockState): Promise<{ origin: string }> {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://x');
    const send = (code: number, body: unknown) => {
      res.statusCode = code;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && url.pathname.endsWith('/memories')) {
      return send(200, { memories: state.rows });
    }
    if (req.method === 'DELETE' && url.pathname.includes('/memories/')) {
      const id = url.pathname.split('/memories/')[1]!;
      state.deletedIds.push(id);
      if (state.deleteStatus) return send(state.deleteStatus, { error: 'not found' });
      const idx = state.rows.findIndex((r) => r.id === id);
      if (idx >= 0) state.rows.splice(idx, 1);
      return send(200, { deleted: true });
    }
    if (req.method === 'POST' && url.pathname.endsWith('/memories/sync')) {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw || '{}');
      state.syncBodies.push(body);
      const fps: string[] = (body.entries ?? []).map((e: { kind: string; content: string }) =>
        memoryFingerprint(e.kind, e.content),
      );
      const blocked = fps.filter((fp) => state.tombstonedFps.includes(fp));
      return send(200, {
        created: 0,
        updated: 0,
        upserted: fps.length - blocked.length,
        tombstonedFingerprints: blocked,
      });
    }
    send(404, { error: 'not found' });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      servers.push(server);
      const port = (server.address() as { port: number }).port;
      resolve({ origin: `http://127.0.0.1:${port}` });
    });
  });
}

function runtimeFor(dir: string, origin: string): ProvonRuntime {
  const ctx = { logger: () => ({ info() {}, warn() {}, debug() {} }) } as never;
  const config = {
    apiOrigin: origin,
    apiKey: 'test-key',
    apiKeyEnv: 'UNSET_X',
    projectId: 'p1',
    mode: 'observe',
    guardEnabled: false,
    traceEnabled: false,
    traceContent: 'full',
    guardFailMode: 'open',
    guardTimeoutMs: 1000,
    flushIntervalMs: 60_000,
    spoolDir: join(dir, 'spool'),
    workbenchUrl: '',
    memoryMode: 'inject',
    memoryFile: 'MEMORY.md',
  } as Config;
  return new ProvonRuntime(ctx, config);
}

describe('ProvonRuntime global memory delete', () => {
  it('deletes the shared row before removing the local entry', async () => {
    const dir = await tempDir();
    const content = 'Always run the typecheck before pushing changes.';
    const fingerprint = memoryFingerprint('workflow', content);
    const state: MockState = {
      rows: [{ id: 'mmem_1', fingerprint, kind: 'workflow', content }],
      deletedIds: [],
      tombstonedFps: [],
      syncBodies: [],
    };
    const { origin } = await startMock(state);
    const runtime = runtimeFor(dir, origin);
    runtime.observeSessionEvent({ id: 's1', header: { cwd: dir } } as never, {
      type: 'session/start',
      seq: 1,
      time: 1,
      data: {},
    });
    await runtime.rememberMemory('s1', { kind: 'workflow', content });
    // The first remember pushed it; the mock already has the row.
    state.rows = [{ id: 'mmem_1', fingerprint, kind: 'workflow', content }];

    const result = await runtime.forgetMemory('s1', fingerprint, { global: true });
    expect(result.removed).toBe(true);
    expect(result.globalDelete).toMatchObject({ attempted: true, resolved: true });
    expect(state.deletedIds).toContain('mmem_1');
    const onDisk = await readFile(join(dir, 'MEMORY.md'), 'utf8');
    expect(onDisk).not.toContain(content);
  });

  it('treats a 404 DELETE as already deleted and still removes the local entry', async () => {
    const dir = await tempDir();
    const content = 'A shared row that another surface already deleted.';
    const fingerprint = memoryFingerprint('workflow', content);
    const state: MockState = {
      rows: [{ id: 'mmem_gone', fingerprint, kind: 'workflow', content }],
      deletedIds: [],
      tombstonedFps: [],
      syncBodies: [],
      deleteStatus: 404,
    };
    const { origin } = await startMock(state);
    const runtime = runtimeFor(dir, origin);
    runtime.observeSessionEvent({ id: 's1', header: { cwd: dir } } as never, {
      type: 'session/start',
      seq: 1,
      time: 1,
      data: {},
    });
    await runtime.rememberMemory('s1', { kind: 'workflow', content });

    const result = await runtime.forgetMemory('s1', fingerprint, { global: true });
    expect(result.removed).toBe(true);
    expect(result.globalDelete).toMatchObject({ attempted: true, resolved: true });
    expect(state.deletedIds).toContain('mmem_gone');
    const onDisk = await readFile(join(dir, 'MEMORY.md'), 'utf8');
    expect(onDisk).not.toContain(content);
  });

  it('rolls back a re-remember of a server-tombstoned fingerprint', async () => {
    const dir = await tempDir();
    const content = 'A statement that was globally deleted earlier.';
    const fingerprint = memoryFingerprint('workflow', content);
    const state: MockState = {
      rows: [],
      deletedIds: [],
      tombstonedFps: [fingerprint],
      syncBodies: [],
    };
    const { origin } = await startMock(state);
    const runtime = runtimeFor(dir, origin);
    runtime.observeSessionEvent({ id: 's2', header: { cwd: dir } } as never, {
      type: 'session/start',
      seq: 1,
      time: 1,
      data: {},
    });

    const result = await runtime.rememberMemory('s2', { kind: 'workflow', content });
    expect(result.blockedByTombstone).toBe(true);
    const onDisk = await readFile(join(dir, 'MEMORY.md'), 'utf8');
    expect(onDisk).not.toContain(content);
  });

  it('keeps blocking the same wording on later remembers without re-pushing', async () => {
    const dir = await tempDir();
    const content = 'A statement that stays globally deleted.';
    const fingerprint = memoryFingerprint('workflow', content);
    const state: MockState = {
      rows: [],
      deletedIds: [],
      tombstonedFps: [fingerprint],
      syncBodies: [],
    };
    const { origin } = await startMock(state);
    const runtime = runtimeFor(dir, origin);
    runtime.observeSessionEvent({ id: 's4', header: { cwd: dir } } as never, {
      type: 'session/start',
      seq: 1,
      time: 1,
      data: {},
    });

    const first = await runtime.rememberMemory('s4', { kind: 'workflow', content });
    expect(first.blockedByTombstone).toBe(true);
    expect(state.syncBodies).toHaveLength(1);

    // The engine cached the global tombstone in-process: the second explicit
    // remember is rolled back locally but does not hit the server again.
    const second = await runtime.rememberMemory('s4', { kind: 'workflow', content });
    expect(second.blockedByTombstone).toBe(true);
    expect(state.syncBodies).toHaveLength(1);
    const onDisk = await readFile(join(dir, 'MEMORY.md'), 'utf8');
    expect(onDisk).not.toContain(content);
  });
});
