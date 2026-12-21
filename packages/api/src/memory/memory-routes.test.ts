import type { AuthResolver } from '@provon/auth/resolver';
import { SingleTenantAuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import { memoryFingerprint, type MemoryRecord, type MemoryStore } from '@provon/memory';
import { describe, expect, it } from 'vitest';
import { MemoryService } from './memory-service.js';
import { createMemoryRoutes } from './memory-routes.js';

const PROJECT = 'proj_1';

function record(overrides: Partial<MemoryRecord>): MemoryRecord {
  return {
    id: 'mmem_1',
    projectId: PROJECT,
    ruleId: 'mmrl_1',
    kind: 'user_preference',
    status: 'active',
    content: 'Prefer concise replies.',
    topics: [],
    confidence: 0.9,
    fingerprint: memoryFingerprint('user_preference', 'Prefer concise replies.'),
    citations: [],
    createdAt: 1,
    updatedAt: 1,
    revision: 1,
    ...overrides,
  };
}

function inMemoryStore(rows: MemoryRecord[]): MemoryStore & { tombstones: Set<string> } {
  const tombstones = new Set<string>();
  return {
    rows,
    tombstones,
    async ensureProject() {},
    async insertMemory(r) {
      rows.push(r);
      return r;
    },
    async getMemory(_p, id) {
      return rows.find((r) => r.id === id) ?? null;
    },
    async findByFingerprint(_p, fp) {
      return rows.find((r) => r.fingerprint === fp) ?? null;
    },
    async listMemories(p, filter = {}) {
      const limit = filter.limit ?? 100;
      const offset = filter.offset ?? 0;
      const scope = filter.status ?? 'active';
      return rows
        .filter((r) => r.projectId === p)
        .filter((r) => !filter.kind || r.kind === filter.kind)
        .filter((r) => scope === 'all' || r.status === scope)
        .slice(offset, offset + limit);
    },
    async searchMemories(p, filter) {
      const scope = filter.status ?? 'active';
      return rows
        .filter((r) => r.projectId === p)
        .filter((r) => scope === 'all' || r.status === scope)
        .slice(0, filter.limit ?? 20);
    },
    async updateMemory(_p, id, patch) {
      const row = rows.find((r) => r.id === id);
      if (!row) return null;
      if (patch.status !== undefined) row.status = patch.status;
      if (patch.content !== undefined) row.content = patch.content;
      if (patch.title !== undefined) row.title = patch.title ?? undefined;
      if (patch.fingerprint !== undefined) row.fingerprint = patch.fingerprint;
      row.updatedAt = patch.updatedAt;
      row.revision += 1;
      return row;
    },
    async deleteMemory(_p, id) {
      const i = rows.findIndex((r) => r.id === id);
      if (i < 0) return false;
      tombstones.add(rows[i]!.fingerprint);
      rows.splice(i, 1);
      return true;
    },
    async findTombstonedFingerprints(_p, fingerprints) {
      return fingerprints.filter((fp) => tombstones.has(fp));
    },
  };
}

function appWith(rows: MemoryRecord[]) {
  const store = inMemoryStore(rows);
  return createMemoryRoutes({
    authResolver: new SingleTenantAuthResolver({ organizationId: 'org_1', projectId: PROJECT }),
    service: new MemoryService(store),
  });
}

function apiKeyContext(capabilities: readonly string[]): RequestContext {
  return {
    organizationId: 'org_1',
    projectId: PROJECT,
    actor: {
      type: 'api_key',
      apiKeyId: 'key_1',
      apiKeyCapabilities: capabilities,
      apiKeyScope: { type: 'project', orgId: 'org_1', projectId: PROJECT },
      accessState: 'active',
    },
  };
}

function appWithApiKey(
  rows: MemoryRecord[],
  capabilities: readonly string[] = ['memory:read', 'memory:write'],
) {
  const store = inMemoryStore(rows);
  const authResolver: AuthResolver = {
    async resolve() {
      return apiKeyContext(capabilities);
    },
  };
  return createMemoryRoutes({ authResolver, service: new MemoryService(store) });
}

describe('memory routes retrieval contract', () => {
  it('search and list both return stored rows', async () => {
    const app = appWith([record({ id: 'mmem_a' }), record({ id: 'mmem_b' })]);

    const search = await app.request(`/v1/projects/${PROJECT}/memories/search`);
    const searchBody = await search.json();
    expect(searchBody.memories.map((m: MemoryRecord) => m.id)).toEqual(['mmem_a', 'mmem_b']);

    const list = await app.request(`/v1/projects/${PROJECT}/memories`);
    const listBody = await list.json();
    expect(listBody.memories).toHaveLength(2);
  });

  it('pages the management list with limit and offset', async () => {
    const app = appWith(
      Array.from({ length: 5 }, (_, i) =>
        record({ id: `mmem_${i}`, content: `Distinct statement number ${i} long enough.` }),
      ),
    );

    const res = await app.request(`/v1/projects/${PROJECT}/memories?limit=2&offset=2`);
    const body = await res.json();

    expect(body.memories.map((m: MemoryRecord) => m.id)).toEqual(['mmem_2', 'mmem_3']);
  });

  it('rejects over-length content and title with 400', async () => {
    const app = appWith([record()]);
    const content = await app.request(`/v1/projects/${PROJECT}/memories/mmem_1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: 'x'.repeat(1001) }),
    });
    expect(content.status).toBe(400);
    const title = await app.request(`/v1/projects/${PROJECT}/memories/mmem_1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 't'.repeat(161) }),
    });
    expect(title.status).toBe(400);
  });

  it('returns 409 when an edited statement collides with another memory', async () => {
    const target = 'A brand new corrected statement long enough.';
    const app = appWith([
      record({ id: 'mmem_1' }),
      record({ id: 'mmem_2', fingerprint: memoryFingerprint('user_preference', target) }),
    ]);
    const res = await app.request(`/v1/projects/${PROJECT}/memories/mmem_1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: target }),
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('MEMORY_CONFLICT');
  });

  it('patches lifecycle status and scopes the management list by status', async () => {
    const app = appWith([record()]);

    const patch = await app.request(`/v1/projects/${PROJECT}/memories/mmem_1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'invalid' }),
    });
    expect(patch.status).toBe(200);
    expect((await patch.json()).memory.status).toBe('invalid');

    const invalidList = await app.request(`/v1/projects/${PROJECT}/memories?status=invalid`);
    expect((await invalidList.json()).memories.map((m: MemoryRecord) => m.id)).toEqual(['mmem_1']);

    const activeList = await app.request(`/v1/projects/${PROJECT}/memories?status=active`);
    expect((await activeList.json()).memories).toHaveLength(0);

    // The agent search surface stays active-only.
    const search = await app.request(`/v1/projects/${PROJECT}/memories/search`);
    expect((await search.json()).memories).toHaveLength(0);

    // The management default returns every lifecycle state.
    const all = await app.request(`/v1/projects/${PROJECT}/memories`);
    expect((await all.json()).memories).toHaveLength(1);

    const reactivate = await app.request(`/v1/projects/${PROJECT}/memories/mmem_1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'active' }),
    });
    expect((await reactivate.json()).memory.status).toBe('active');
  });

  it('rejects unknown status values on patch and query with 400', async () => {
    const app = appWith([record()]);
    const badPatch = await app.request(`/v1/projects/${PROJECT}/memories/mmem_1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'archived' }),
    });
    expect(badPatch.status).toBe(400);

    const badQuery = await app.request(`/v1/projects/${PROJECT}/memories?status=archived`);
    expect(badQuery.status).toBe(400);
  });

  it('syncs file entries idempotently via POST /sync', async () => {
    const rows: MemoryRecord[] = [];
    const app = appWith(rows);
    const body = {
      entries: [{ kind: 'workflow', content: 'Run the release steps in dependency order now.' }],
    };

    const first = await app.request(`/v1/projects/${PROJECT}/memories/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ created: 1, updated: 0, upserted: 1 });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.citations[0]!.conversationId).toBe('local:MEMORY.md');

    const second = await app.request(`/v1/projects/${PROJECT}/memories/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(await second.json()).toMatchObject({ created: 0, updated: 1, upserted: 1 });
    expect(rows).toHaveLength(1);
  });

  it('rejects invalid sync payloads with 400', async () => {
    const app = appWith([]);
    const post = (payload: unknown) =>
      app.request(`/v1/projects/${PROJECT}/memories/sync`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });

    expect((await post({})).status).toBe(400);
    expect(
      (await post({ entries: [{ kind: 'nope', content: 'a valid enough statement.' }] })).status,
    ).toBe(400);
    expect((await post({ entries: [{ kind: 'workflow', content: 'short' }] })).status).toBe(400);
    expect((await post({ entries: 'nope' })).status).toBe(400);
  });
});

describe('memory public key-derived routes', () => {
  it('serves context from the key project without a project path segment', async () => {
    const app = appWithApiKey([record()]);

    const response = await app.request('/v1/memories/context?layer=baseline&limit=4');

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.memories.map((m: MemoryRecord) => m.id)).toEqual(['mmem_1']);
    expect(typeof body.context).toBe('string');
  });

  it('mirrors list, search, get, patch, sync and delete at /v1/memories', async () => {
    const app = appWithApiKey([record()]);

    expect((await app.request('/v1/memories')).status).toBe(200);
    expect((await app.request('/v1/memories/search')).status).toBe(200);
    expect((await app.request('/v1/memories/mmem_1')).status).toBe(200);
    expect(
      (
        await app.request('/v1/memories/mmem_1', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status: 'invalid' }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request('/v1/memories/sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            entries: [{ kind: 'workflow', content: 'Run release steps in order now.' }],
          }),
        })
      ).status,
    ).toBe(200);
    expect((await app.request('/v1/memories/mmem_1', { method: 'DELETE' })).status).toBe(200);
  });

  it('requires an API key with memory capability on public routes', async () => {
    const sessionApp = appWith([record()]);
    const sessionResponse = await sessionApp.request('/v1/memories/context');
    expect(sessionResponse.status).toBe(401);

    const readOnlyApp = appWithApiKey([record()], ['memory:read']);
    expect((await readOnlyApp.request('/v1/memories/context')).status).toBe(200);
    expect(
      (
        await readOnlyApp.request('/v1/memories/mmem_1', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status: 'invalid' }),
        })
      ).status,
    ).toBe(403);
  });
});
