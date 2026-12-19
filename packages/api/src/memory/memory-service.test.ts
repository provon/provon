import { describe, expect, it } from 'vitest';
import { memoryFingerprint, type MemoryRecord, type MemoryStore } from '@provon/memory';
import { MemoryConflictError, MemoryService } from './memory-service.js';

function memoryStore(initial: MemoryRecord[] = []): MemoryStore & { rows: MemoryRecord[] } {
  const rows = [...initial];
  const primaryKeys = new Set(rows.map((row) => `${row.projectId}:${row.id}`));
  return {
    rows,
    async ensureProject() {},
    async insertMemory(record) {
      const key = `${record.projectId}:${record.id}`;
      if (primaryKeys.has(key)) throw new Error('SQLITE_CONSTRAINT_PRIMARYKEY');
      primaryKeys.add(key);
      rows.push(record);
      return record;
    },
    async getMemory(_projectId, id) {
      return rows.find((row) => row.id === id) ?? null;
    },
    async findByFingerprint(_projectId, fingerprint) {
      // The real adapter matches the unique natural key regardless of status.
      return rows.find((row) => row.fingerprint === fingerprint) ?? null;
    },
    async listMemories(projectId, filter = {}) {
      return rows
        .filter((row) => row.projectId === projectId)
        .filter((row) => !filter.kind || row.kind === filter.kind)
        .filter((row) => !filter.status || row.status === filter.status);
    },
    async searchMemories(projectId, filter) {
      const now = filter.nowMs;
      return rows
        .filter((row) => row.projectId === projectId)
        .filter((row) => row.status === 'active')
        .filter((row) => row.expiresAt === null || row.expiresAt > now)
        .filter((row) => !filter.kind || row.kind === filter.kind)
        .filter((row) => {
          const q = filter.query?.toLowerCase();
          if (!q) return true;
          return `${row.title ?? ''} ${row.content} ${row.topics.join(' ')}`
            .toLowerCase()
            .includes(q);
        })
        .slice(0, filter.limit ?? 20);
    },
    async updateMemory(_projectId, id, patch) {
      const row = rows.find((item) => item.id === id);
      if (!row) return null;
      if (patch.content !== undefined) row.content = patch.content;
      if (patch.title !== undefined) row.title = patch.title ?? undefined;
      if (patch.topics !== undefined) row.topics = patch.topics;
      if (patch.citations !== undefined) row.citations = patch.citations;
      if (patch.confidence !== undefined) row.confidence = patch.confidence;
      if (patch.status !== undefined) row.status = patch.status;
      if (patch.expiresAt !== undefined) row.expiresAt = patch.expiresAt;
      if (patch.fingerprint !== undefined) row.fingerprint = patch.fingerprint;
      row.updatedAt = patch.updatedAt;
      row.revision += 1;
      return row;
    },
    async deleteMemory(_projectId, id) {
      const index = rows.findIndex((row) => row.id === id);
      if (index < 0) return false;
      rows.splice(index, 1);
      return true;
    },
    async expireMemories() {
      return 0;
    },
  };
}

function candidate(content: string, kind: MemoryRecord['kind'] = 'user_preference') {
  return {
    kind,
    content,
    title: null,
    topics: ['testing'],
    confidence: 0.9,
    citations: [{ conversationId: 'c1', excerpt: content.slice(0, 20) }],
  };
}

const baseRecord = {
  id: 'mmem_a',
  projectId: 'p1',
  ruleId: 'r',
  kind: 'user_preference' as const,
  content: 'Prefer Chinese replies.',
  topics: [],
  confidence: 0.9,
  fingerprint: 'f1',
  status: 'active',
  citations: [],
  createdAt: 1,
  updatedAt: 1,
  expiresAt: null,
  revision: 1,
};

describe('MemoryService.applyCandidates', () => {
  it('inserts new memories with stable ids and TTL', async () => {
    const store = memoryStore();
    const service = new MemoryService(store);
    const now = 1_000_000;
    const result = await service.applyCandidates('p1', [
      {
        ruleId: 'mmrl_1',
        candidate: candidate('Always run pnpm test before committing.'),
        ttlDays: 7,
        now,
      },
    ]);
    expect(result.created).toBe(1);
    expect(store.rows[0]!.id).toMatch(/^mmem/);
    expect(store.rows[0]!.expiresAt).toBe(now + 7 * 86_400_000);
  });

  it('upserts the same fingerprint instead of duplicating', async () => {
    const store = memoryStore();
    const service = new MemoryService(store);
    const item = {
      ruleId: 'r',
      candidate: candidate('Run pnpm test before commit.'),
      ttlDays: null,
      now: 1,
    };
    await service.applyCandidates('p1', [item]);
    const second = await service.applyCandidates('p1', [
      { ...item, now: 2, candidate: { ...item.candidate, confidence: 0.95 } },
    ]);
    expect(second.updated).toBe(1);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]!.revision).toBeGreaterThan(1);
  });

  it('reactivates a manually superseded row for the same fingerprint without a PK collision', async () => {
    const fingerprint = memoryFingerprint('user_preference', 'Prefer Chinese replies.');
    const store = memoryStore([{ ...baseRecord, fingerprint, status: 'superseded' }]);
    const service = new MemoryService(store);
    const result = await service.applyCandidates('p1', [
      {
        ruleId: 'r',
        candidate: candidate('Prefer Chinese replies.'),
        ttlDays: null,
        now: 2,
      },
    ]);
    expect(result.updated).toBe(1);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]!.status).toBe('active');
  });

  it('reactivates an expired row for the same fingerprint', async () => {
    const fingerprint = memoryFingerprint('user_preference', 'Prefer Chinese replies.');
    const store = memoryStore([{ ...baseRecord, fingerprint, status: 'expired', expiresAt: 0 }]);
    const service = new MemoryService(store);
    const result = await service.applyCandidates('p1', [
      {
        ruleId: 'r',
        candidate: candidate('Prefer Chinese replies.'),
        ttlDays: null,
        now: 2,
      },
    ]);
    expect(result.updated).toBe(1);
    expect(store.rows[0]!.status).toBe('active');
  });
});

describe('MemoryService.revise', () => {
  it('recomputes the fingerprint when content is edited', async () => {
    const store = memoryStore([{ ...baseRecord }]);
    const service = new MemoryService(store);
    const updated = await service.revise(
      'p1',
      'mmem_a',
      { content: 'Prefer English replies after 2026.' },
      10,
    );
    expect(updated).not.toBeNull();
    expect(store.rows[0]!.fingerprint).not.toBe('f1');
    expect(store.rows[0]!.id).toBe('mmem_a');
  });

  it('rejects an edit whose fingerprint collides with another memory', async () => {
    const store = memoryStore([
      { ...baseRecord },
      { ...baseRecord, id: 'mmem_b', fingerprint: 'other-fp' },
    ]);
    const service = new MemoryService(store);
    const target = 'A corrected statement that is long enough.';
    // Another row already owns the fingerprint of the intended new content.
    store.rows[1]!.fingerprint = memoryFingerprint('user_preference', target);
    await expect(service.revise('p1', 'mmem_a', { content: target }, 10)).rejects.toBeInstanceOf(
      MemoryConflictError,
    );
  });
});

describe('MemoryService.injectionContext', () => {
  it('builds context only from fresh active memories', async () => {
    const store = memoryStore([
      { ...baseRecord },
      {
        ...baseRecord,
        id: 'mmem_b',
        status: 'expired',
        fingerprint: 'f2',
        content: 'Expired fact.',
        expiresAt: 0,
      },
    ]);
    const service = new MemoryService(store);
    const context = await service.injectionContext('p1', { now: 100 });
    expect(context.memories).toHaveLength(1);
    expect(context.text).toContain('Prefer Chinese replies.');
  });

  it('excludes active rows past their TTL at read time', async () => {
    const store = memoryStore([{ ...baseRecord, id: 'mmem_c', expiresAt: 50 }]);
    const service = new MemoryService(store);
    const context = await service.injectionContext('p1', { now: 100 });
    expect(context.memories).toHaveLength(0);
    expect(context.text).toBeNull();
  });
});
