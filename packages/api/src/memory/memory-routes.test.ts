import { SingleTenantAuthResolver } from '@provon/auth/resolver';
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
    content: 'Prefer concise replies.',
    topics: [],
    confidence: 0.9,
    status: 'active',
    fingerprint: memoryFingerprint('user_preference', 'Prefer concise replies.'),
    citations: [],
    createdAt: 1,
    updatedAt: 1,
    expiresAt: null,
    revision: 1,
    ...overrides,
  };
}

function inMemoryStore(rows: MemoryRecord[]): MemoryStore {
  return {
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
      return rows
        .filter((r) => r.projectId === p)
        .filter((r) => !filter.status || r.status === filter.status);
    },
    async searchMemories(p, filter) {
      return rows
        .filter((r) => r.projectId === p)
        .filter((r) => r.status === 'active')
        .filter((r) => r.expiresAt === null || r.expiresAt > filter.nowMs)
        .slice(0, filter.limit ?? 20);
    },
    async updateMemory(_p, id, patch) {
      const row = rows.find((r) => r.id === id);
      if (!row) return null;
      if (patch.content !== undefined) row.content = patch.content;
      if (patch.title !== undefined) row.title = patch.title ?? undefined;
      if (patch.status !== undefined) row.status = patch.status;
      if (patch.fingerprint !== undefined) row.fingerprint = patch.fingerprint;
      row.updatedAt = patch.updatedAt;
      row.revision += 1;
      return row;
    },
    async deleteMemory(_p, id) {
      const i = rows.findIndex((r) => r.id === id);
      if (i < 0) return false;
      rows.splice(i, 1);
      return true;
    },
    async expireMemories() {
      return 0;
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

describe('memory routes retrieval contract', () => {
  it('search only returns active unexpired rows while list keeps every status', async () => {
    const app = appWith([
      record({ id: 'mmem_active' }),
      record({ id: 'mmem_superseded', status: 'superseded' }),
      record({ id: 'mmem_expired_status', status: 'expired' }),
      record({ id: 'mmem_ttl', expiresAt: 1 }),
    ]);

    const search = await app.request(`/v1/projects/${PROJECT}/memories/search`);
    // The route uses real Date.now(); the TTL fixture (expiresAt=1) is long past.
    const searchBody = await search.json();
    expect(searchBody.memories.map((m: MemoryRecord) => m.id)).toEqual(['mmem_active']);

    const list = await app.request(`/v1/projects/${PROJECT}/memories`);
    const listBody = await list.json();
    expect(listBody.memories).toHaveLength(4);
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
});
