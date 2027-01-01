import { describe, expect, it, vi } from 'vitest';
import type { RuleStore, StoredRule } from '@provon/rules';
import { defaultMemoryRuleConfiguration, MEMORY_RULE_KEY } from '@provon/memory';
import { memoryRuleToCanonical, LEARN_OWNER, LEARN_BINDING_ID } from '@provon/memory/projection';
import {
  memoryFingerprint,
  type MemoryListFilter,
  type MemoryRecord,
  type MemoryStore,
} from '@provon/memory';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import { MemoryService } from './memory-service.js';
import {
  MemoryReconciliationExecutor,
  buildReconciliationPrompt,
} from './memory-reconciliation.js';
import { hashMemoryReconciliationSpanId } from './memory-reconciliation-span.js';
import type { MemoryReconciliationSpanRecord } from './memory-reconciliation-span.js';

const PROJECT = 'p1';
const ORG = 'org_1';

function organizations() {
  return { resolveOrganizationId: vi.fn(async () => ORG) };
}

function filler(prefix: string, count = 5): MemoryRecord[] {
  return Array.from({ length: count }, (_, index) =>
    record({
      id: `mmem_${prefix}_${index}`,
      content: `Filler convention ${prefix} number ${index} long enough.`,
      updatedAt: 20 + index,
    }),
  );
}
const NOW = 10_000_000;
const SINCE = 100;

function memoryMemoryStore(initial: MemoryRecord[] = []): MemoryStore & { rows: MemoryRecord[] } {
  const rows = initial.map((row) => structuredClone(row));
  return {
    rows,
    async insertMemory(record) {
      if (
        rows.some(
          (row) =>
            row.orgId === record.orgId &&
            row.fingerprint === record.fingerprint &&
            row.visibility === record.visibility &&
            (record.visibility === 'org' || row.projectId === record.projectId),
        )
      ) {
        throw new Error('SQLITE_CONSTRAINT_UNIQUE');
      }
      rows.push(structuredClone(record));
      return structuredClone(record);
    },
    async getMemory(orgId, id) {
      const found = rows.find((row) => row.orgId === orgId && row.id === id);
      return found ? structuredClone(found) : null;
    },
    async findByFingerprint(orgId, fingerprint, scope) {
      const found = rows.find(
        (row) =>
          row.orgId === orgId &&
          row.fingerprint === fingerprint &&
          row.visibility === scope.visibility &&
          (scope.visibility === 'org' || row.projectId === (scope.projectId ?? null)),
      );
      return found ? structuredClone(found) : null;
    },
    async listMemories(orgId, filter: MemoryListFilter = {}) {
      const scope = filter.status ?? 'active';
      const matched = rows
        .filter((row) => row.orgId === orgId)
        .filter((row) => scope === 'all' || row.status === scope)
        .filter((row) =>
          filter.projectId === undefined
            ? true
            : row.visibility === 'org' || row.projectId === filter.projectId,
        )
        .sort((a, b) => {
          if (filter.pinnedFirst && Number(b.pinned) !== Number(a.pinned)) {
            return Number(b.pinned) - Number(a.pinned);
          }
          return b.updatedAt - a.updatedAt || b.id.localeCompare(a.id);
        });
      const offset = filter.offset ?? 0;
      return matched
        .slice(offset, offset + (filter.limit ?? 100))
        .map((row) => structuredClone(row));
    },
    async updateMemory(orgId, id, patch) {
      const index = rows.findIndex((row) => row.orgId === orgId && row.id === id);
      if (index < 0) return null;
      const row = rows[index]!;
      const next: MemoryRecord = {
        ...row,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
        ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
        ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
        ...(patch.content !== undefined ? { content: patch.content } : {}),
        ...(patch.topics !== undefined ? { topics: [...patch.topics] } : {}),
        ...(patch.citations !== undefined ? { citations: structuredClone(patch.citations) } : {}),
        ...(patch.fingerprint !== undefined ? { fingerprint: patch.fingerprint } : {}),
        updatedAt: patch.updatedAt,
      };
      rows[index] = next;
      return structuredClone(next);
    },
    async deleteMemory(orgId, id) {
      const index = rows.findIndex((row) => row.orgId === orgId && row.id === id);
      if (index < 0) return false;
      rows.splice(index, 1);
      return true;
    },
  };
}

function record(overrides: Partial<MemoryRecord> & { id: string; content: string }): MemoryRecord {
  return {
    orgId: ORG,
    projectId: null,
    visibility: 'org',
    status: 'active',
    pinned: false,
    topics: [],
    fingerprint: memoryFingerprint(overrides.content),
    citations: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function ruleStore(configuration = defaultMemoryRuleConfiguration()): RuleStore {
  const entry: StoredRule = {
    owner: LEARN_OWNER,
    bindingId: LEARN_BINDING_ID,
    rule: memoryRuleToCanonical({
      id: 'mmrl_memory',
      key: MEMORY_RULE_KEY,
      status: 'enabled',
      configuration,
    }),
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  return {
    listRules: vi.fn(async (_projectId, filter) =>
      filter?.enabled ? [entry].filter((candidate) => candidate.rule.enabled) : [entry],
    ),
    getRule: vi.fn(async () => null),
    getRuleByKey: vi.fn(async () => null),
    ensureRules: vi.fn(async () => {}),
    updateRule: vi.fn(async () => null),
    listFamilySettings: vi.fn(async () => ({})),
    getFamilySettings: vi.fn(async () => null),
    putFamilySettings: vi.fn(async (_, __, settings) => settings),
    ensureFamilySettings: vi.fn(async () => {}),
  } as unknown as RuleStore;
}

function evidenceService(
  conversations: Array<{
    conversationId: string;
    text: string;
    eventId?: string;
    traceId?: string;
  }>,
) {
  return {
    listConversationActivities: vi.fn(
      async () =>
        ({
          items: conversations.map((conversation, index) => ({
            conversationId: conversation.conversationId,
            firstActivityAt: 150 + index,
            lastActivityAt: 200 + index,
            traceCount: 1,
            sampleTraceIds: [conversation.traceId ?? 'trace_1'],
          })),
          nextCursor: null,
        }) as never,
    ),
    conversationTrajectoryEvidence: vi.fn(async () =>
      conversations.map(
        (conversation) =>
          ({
            conversationId: conversation.conversationId,
            events: [
              {
                id: conversation.eventId ?? 'e1',
                content: { role: 'user', text: conversation.text },
                source: { traceId: conversation.traceId ?? 'trace_1' },
              },
            ],
          }) as unknown as ConversationTrajectoryEvidence,
      ),
    ),
  };
}

describe('MemoryReconciliationExecutor', () => {
  it('returns a validated dry-run plan without writing or recording a span', async () => {
    const rows = [
      record({ id: 'mmem_old', content: 'Deploy with npm run deploy.', updatedAt: 2 }),
      record({ id: 'mmem_keep', content: 'Prefer pnpm over npm.', updatedAt: 1 }),
      record({ id: 'mmem_dup', content: 'Always use pnpm for installs.', updatedAt: 3 }),
      ...filler('a'),
    ];
    const store = memoryMemoryStore(rows);
    const rules = ruleStore();
    const spanSink = { record: vi.fn(async () => undefined) };
    const extract = vi.fn(async () =>
      JSON.stringify({
        ops: [
          {
            op: 'archive',
            id: 'mmem_old',
            reason: 'wrong',
            citations: [{ conversationId: 'c1', excerpt: 'we deploy with pnpm run deploy' }],
          },
          {
            op: 'archive',
            id: 'mmem_dup',
            reason: 'duplicate',
            duplicateOf: 'mmem_keep',
          },
          {
            op: 'create',
            content: 'Deploy with pnpm run deploy.',
            confidence: 0.9,
            citations: [{ conversationId: 'c1', excerpt: 'we deploy with pnpm run deploy' }],
          },
        ],
      }),
    );
    const executor = new MemoryReconciliationExecutor({
      ruleStore: rules,
      memoryService: new MemoryService(store),
      evidence: evidenceService([
        { conversationId: 'c1', text: 'We switched: we deploy with pnpm run deploy now.' },
      ]),
      model: { extract },
      spanSink,
      projectOrganizations: organizations(),
      now: () => NOW,
    });

    const result = await executor.run(PROJECT, { sinceMs: SINCE });

    expect(rules.listRules).toHaveBeenCalledWith(ORG, { owner: LEARN_OWNER, enabled: true });
    expect(extract).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      applied: false,
      status: 'completed',
      conversations: 1,
      memoriesConsidered: 8,
      created: 0,
      updated: 0,
      archived: 0,
      rejected: [],
    });
    expect(result.operations).toHaveLength(3);
    expect(store.rows.every((row) => row.status === 'active')).toBe(true);
    expect(spanSink.record).not.toHaveBeenCalled();
    const call = extract.mock.calls[0]![0] as { system: string; prompt: string; trace?: unknown };
    expect(call.system).toContain('reconcile a project shared memory library');
    expect(call.prompt).toContain('id=mmem_old :: Deploy with npm run deploy.');
    expect(call.prompt).toContain('c1');
    expect(call.trace).toEqual({
      traceId: 'trace_1',
      parentSpanId: hashMemoryReconciliationSpanId(PROJECT, 'trace_1', NOW),
    });
  });

  it('applies archives, merges duplicate citations, creates memories and records a span', async () => {
    const rows = [
      record({
        id: 'mmem_old',
        content: 'Deploy with npm run deploy.',
        updatedAt: 2,
        citations: [{ conversationId: 'c0', excerpt: 'npm run deploy' }],
      }),
      record({
        id: 'mmem_keep',
        content: 'Prefer pnpm over npm.',
        updatedAt: 1,
        topics: ['tooling'],
      }),
      record({
        id: 'mmem_dup',
        content: 'Always use pnpm for installs.',
        updatedAt: 3,
        topics: ['tooling', 'installs'],
        citations: [{ conversationId: 'c0', excerpt: 'use pnpm for installs' }],
      }),
      ...filler('b'),
    ];
    const store = memoryMemoryStore(rows);
    const spanSink = {
      record: vi.fn(async (_record: MemoryReconciliationSpanRecord) => undefined),
    };
    const extract = vi.fn(async () =>
      JSON.stringify({
        ops: [
          {
            op: 'archive',
            id: 'mmem_old',
            reason: 'wrong',
            citations: [{ conversationId: 'c1', excerpt: 'we deploy with pnpm run deploy' }],
          },
          { op: 'archive', id: 'mmem_dup', reason: 'duplicate', duplicateOf: 'mmem_keep' },
          {
            op: 'create',
            content: 'Deploy with pnpm run deploy.',
            confidence: 0.9,
            citations: [{ conversationId: 'c1', excerpt: 'we deploy with pnpm run deploy' }],
          },
        ],
      }),
    );
    const executor = new MemoryReconciliationExecutor({
      ruleStore: ruleStore(),
      memoryService: new MemoryService(store),
      evidence: evidenceService([
        { conversationId: 'c1', text: 'We switched: we deploy with pnpm run deploy now.' },
      ]),
      model: { extract },
      spanSink,
      projectOrganizations: organizations(),
      now: () => NOW,
    });

    const result = await executor.run(PROJECT, { sinceMs: SINCE, apply: true });

    expect(result).toMatchObject({
      applied: true,
      status: 'completed',
      archived: 2,
      created: 1,
      updated: 0,
    });
    const byId = new Map(store.rows.map((row) => [row.id, row]));
    expect(byId.get('mmem_old')?.status).toBe('archived');
    expect(byId.get('mmem_dup')?.status).toBe('archived');
    expect(byId.get('mmem_keep')?.citations).toEqual([
      { conversationId: 'c0', excerpt: 'use pnpm for installs' },
    ]);
    expect(byId.get('mmem_keep')?.topics).toEqual(['tooling', 'installs']);
    const created = store.rows.find((row) => row.content === 'Deploy with pnpm run deploy.');
    expect(created).toMatchObject({
      orgId: ORG,
      projectId: PROJECT,
      visibility: 'project',
    });

    expect(spanSink.record).toHaveBeenCalledTimes(1);
    const spanRecord = spanSink.record.mock.calls[0]![0]!;
    expect(spanRecord).toMatchObject({
      projectId: PROJECT,
      conversationId: 'c1',
      traceId: 'trace_1',
      spanId: hashMemoryReconciliationSpanId(PROJECT, 'trace_1', NOW),
      parentSpanId: null,
    });
    expect(spanRecord.result.archived).toBe(2);
  });

  it('consumes organization-visible and project memories while excluding other projects', async () => {
    const rows = [
      record({
        id: 'mmem_org',
        content: 'Organization convention long enough.',
        updatedAt: 3,
      }),
      record({
        id: 'mmem_p1',
        content: 'Project one convention long enough.',
        visibility: 'project',
        projectId: PROJECT,
        updatedAt: 2,
      }),
      record({
        id: 'mmem_p2',
        content: 'Project two convention long enough.',
        visibility: 'project',
        projectId: 'p2',
        updatedAt: 1,
      }),
    ];
    const rules = ruleStore();
    const extract = vi.fn(async () => JSON.stringify({ ops: [] }));
    const executor = new MemoryReconciliationExecutor({
      ruleStore: rules,
      memoryService: new MemoryService(memoryMemoryStore(rows)),
      evidence: evidenceService([
        { conversationId: 'c1', text: 'we talked about conventions today' },
      ]),
      model: { extract },
      projectOrganizations: organizations(),
      now: () => NOW,
    });

    const result = await executor.run(PROJECT, { sinceMs: SINCE });

    expect(result.memoriesConsidered).toBe(2);
    const call = extract.mock.calls[0]![0] as { prompt: string };
    expect(call.prompt).toContain('mmem_org');
    expect(call.prompt).toContain('mmem_p1');
    expect(call.prompt).not.toContain('mmem_p2');
    expect(rules.listRules).toHaveBeenCalledWith(ORG, { owner: LEARN_OWNER, enabled: true });
  });

  it('never archives pinned memories', async () => {
    const rows = [
      record({
        id: 'mmem_pinned',
        content: 'Always use pnpm over npm.',
        pinned: true,
        updatedAt: 1,
      }),
      record({ id: 'mmem_dup', content: 'Always use pnpm for installs.', updatedAt: 2 }),
    ];
    const store = memoryMemoryStore(rows);
    const executor = new MemoryReconciliationExecutor({
      ruleStore: ruleStore(),
      memoryService: new MemoryService(store),
      evidence: evidenceService([{ conversationId: 'c1', text: 'anything enough here' }]),
      model: {
        extract: vi.fn(async () =>
          JSON.stringify({
            ops: [
              { op: 'archive', id: 'mmem_pinned', reason: 'duplicate', duplicateOf: 'mmem_dup' },
            ],
          }),
        ),
      },
      projectOrganizations: organizations(),
      now: () => NOW,
    });

    const result = await executor.run(PROJECT, { sinceMs: SINCE, apply: true });

    expect(result.operations).toEqual([]);
    expect(result.rejected).toEqual([
      { index: 0, reasons: ['pinned memories cannot be archived'] },
    ]);
    expect(result.archived).toBe(0);
    expect(store.rows.find((row) => row.id === 'mmem_pinned')?.status).toBe('active');
  });

  it('rejects creates and archives whose citations are not grounded in the evidence', async () => {
    const rows = [record({ id: 'mmem_old', content: 'Deploy with npm run deploy.', updatedAt: 1 })];
    const executor = new MemoryReconciliationExecutor({
      ruleStore: ruleStore(),
      memoryService: new MemoryService(memoryMemoryStore(rows)),
      evidence: evidenceService([{ conversationId: 'c1', text: 'we deploy with pnpm run deploy' }]),
      model: {
        extract: vi.fn(async () =>
          JSON.stringify({
            ops: [
              {
                op: 'archive',
                id: 'mmem_old',
                reason: 'superseded',
                citations: [{ conversationId: 'other', excerpt: 'we deploy with pnpm run deploy' }],
              },
              {
                op: 'create',
                content: 'Deploy with pnpm run deploy.',
                confidence: 0.9,
                citations: [
                  { conversationId: 'c1', excerpt: 'nothing like this appears anywhere' },
                ],
              },
              {
                op: 'create',
                content: 'Low confidence statement about deploying.',
                confidence: 0.2,
                citations: [{ conversationId: 'c1', excerpt: 'we deploy with pnpm run deploy' }],
              },
            ],
          }),
        ),
      },
      projectOrganizations: organizations(),
      now: () => NOW,
    });

    const result = await executor.run(PROJECT, { sinceMs: SINCE });

    expect(result.operations).toEqual([]);
    expect(result.rejected.map((entry) => entry.reasons)).toEqual([
      ['archive reason requires a citation grounded in the reconciliation evidence'],
      ['candidate is not grounded in the reconciliation evidence'],
      ['candidate confidence is below the publishing floor'],
    ]);
  });

  it('drops operations whose memory changed while the model was called', async () => {
    const rows = [record({ id: 'mmem_old', content: 'Deploy with npm run deploy.', updatedAt: 1 })];
    const store = memoryMemoryStore(rows);
    const executor = new MemoryReconciliationExecutor({
      ruleStore: ruleStore(),
      memoryService: new MemoryService(store),
      evidence: evidenceService([{ conversationId: 'c1', text: 'we deploy with pnpm run deploy' }]),
      model: {
        extract: vi.fn(async () => {
          const row = store.rows.find((item) => item.id === 'mmem_old')!;
          row.updatedAt = 99;
          return JSON.stringify({
            ops: [
              {
                op: 'archive',
                id: 'mmem_old',
                reason: 'wrong',
                citations: [{ conversationId: 'c1', excerpt: 'we deploy with pnpm run deploy' }],
              },
            ],
          });
        }),
      },
      projectOrganizations: organizations(),
      now: () => NOW,
    });

    const result = await executor.run(PROJECT, { sinceMs: SINCE, apply: true });

    expect(result.operations).toEqual([]);
    expect(result.rejected).toEqual([
      { index: 0, reasons: ['memory changed during reconciliation'] },
    ]);
    expect(result.archived).toBe(0);
    expect(store.rows[0]!.status).toBe('active');
  });

  it('caps archives at a quarter of the snapshot with a floor of one', async () => {
    const rows = [
      record({ id: 'mmem_1', content: 'Convention one long enough.', updatedAt: 1 }),
      record({ id: 'mmem_2', content: 'Convention two long enough.', updatedAt: 2 }),
      record({ id: 'mmem_3', content: 'Convention three long enough.', updatedAt: 3 }),
      record({ id: 'mmem_4', content: 'Convention four long enough.', updatedAt: 4 }),
    ];
    const executor = new MemoryReconciliationExecutor({
      ruleStore: ruleStore(),
      memoryService: new MemoryService(memoryMemoryStore(rows)),
      evidence: evidenceService([
        { conversationId: 'c1', text: 'we talked about conventions today' },
      ]),
      model: {
        extract: vi.fn(async () =>
          JSON.stringify({
            ops: [
              { op: 'archive', id: 'mmem_1', reason: 'duplicate', duplicateOf: 'mmem_3' },
              { op: 'archive', id: 'mmem_2', reason: 'duplicate', duplicateOf: 'mmem_4' },
            ],
          }),
        ),
      },
      projectOrganizations: organizations(),
      now: () => NOW,
    });

    const result = await executor.run(PROJECT, { sinceMs: SINCE });

    expect(result.operations).toHaveLength(1);
    expect(result.rejected).toEqual([{ index: 1, reasons: ['archive cap reached for this run'] }]);
  });

  it('rejects a duplicate archive whose keeper is archived by the same run', async () => {
    const rows = [
      record({ id: 'mmem_1', content: 'Convention one long enough.', updatedAt: 1 }),
      record({ id: 'mmem_2', content: 'Convention two long enough.', updatedAt: 2 }),
    ];
    const executor = new MemoryReconciliationExecutor({
      ruleStore: ruleStore(),
      memoryService: new MemoryService(memoryMemoryStore(rows)),
      evidence: evidenceService([
        { conversationId: 'c1', text: 'we talked about conventions today' },
      ]),
      model: {
        extract: vi.fn(async () =>
          JSON.stringify({
            ops: [
              { op: 'archive', id: 'mmem_1', reason: 'duplicate', duplicateOf: 'mmem_2' },
              { op: 'archive', id: 'mmem_2', reason: 'duplicate', duplicateOf: 'mmem_1' },
            ],
          }),
        ),
      },
      projectOrganizations: organizations(),
      now: () => NOW,
    });

    const result = await executor.run(PROJECT, { sinceMs: SINCE });

    expect(result.operations).toEqual([]);
    expect(result.rejected.map((entry) => entry.reasons[0])).toEqual([
      'duplicateOf is also archived in this run',
      'duplicateOf is also archived in this run',
    ]);
  });

  it('rejects archiving the same memory twice in one run', async () => {
    const rows = [
      record({ id: 'mmem_1', content: 'Convention one long enough.', updatedAt: 1 }),
      record({ id: 'mmem_2', content: 'Convention two long enough.', updatedAt: 2 }),
      ...filler('c', 3),
    ];
    const executor = new MemoryReconciliationExecutor({
      ruleStore: ruleStore(),
      memoryService: new MemoryService(memoryMemoryStore(rows)),
      evidence: evidenceService([
        { conversationId: 'c1', text: 'we talked about conventions today' },
      ]),
      model: {
        extract: vi.fn(async () =>
          JSON.stringify({
            ops: [
              { op: 'archive', id: 'mmem_1', reason: 'duplicate', duplicateOf: 'mmem_2' },
              { op: 'archive', id: 'mmem_1', reason: 'duplicate', duplicateOf: 'mmem_2' },
            ],
          }),
        ),
      },
      projectOrganizations: organizations(),
      now: () => NOW,
    });

    const result = await executor.run(PROJECT, { sinceMs: SINCE });

    expect(result.operations).toEqual([]);
    expect(result.rejected.map((entry) => entry.reasons[0])).toEqual([
      'memory is archived more than once in this run',
      'memory is archived more than once in this run',
    ]);
  });

  it('skips when the rule, library, evidence or model is missing', async () => {
    const noRule = new MemoryReconciliationExecutor({
      ruleStore: { listRules: vi.fn(async () => []) } as unknown as RuleStore,
      memoryService: new MemoryService(memoryMemoryStore()),
      evidence: evidenceService([]),
      model: null,
      projectOrganizations: organizations(),
      now: () => NOW,
    });
    expect((await noRule.run(PROJECT)).skipped).toEqual(['memory_rule_not_configured']);

    const empty = new MemoryReconciliationExecutor({
      ruleStore: ruleStore(),
      memoryService: new MemoryService(memoryMemoryStore()),
      evidence: evidenceService([]),
      model: null,
      projectOrganizations: organizations(),
      now: () => NOW,
    });
    expect((await empty.run(PROJECT)).skipped).toEqual(['library_empty']);

    const rows = [record({ id: 'mmem_1', content: 'Convention one long enough.', updatedAt: 1 })];
    const noEvidence = new MemoryReconciliationExecutor({
      ruleStore: ruleStore(),
      memoryService: new MemoryService(memoryMemoryStore(rows)),
      evidence: evidenceService([]),
      model: null,
      projectOrganizations: organizations(),
      now: () => NOW,
    });
    const noEvidenceResult = await noEvidence.run(PROJECT, { sinceMs: SINCE });
    expect(noEvidenceResult.skipped).toEqual(['no_new_evidence']);
    expect(noEvidenceResult.status).toBe('skipped');

    const noModel = new MemoryReconciliationExecutor({
      ruleStore: ruleStore(),
      memoryService: new MemoryService(memoryMemoryStore(rows)),
      evidence: evidenceService([
        { conversationId: 'c1', text: 'we talked about conventions today' },
      ]),
      model: null,
      projectOrganizations: organizations(),
      now: () => NOW,
    });
    expect((await noModel.run(PROJECT, { sinceMs: SINCE })).skipped).toEqual([
      'model_not_configured',
    ]);
  });

  it('maps a model failure to failed status', async () => {
    const rows = [record({ id: 'mmem_1', content: 'Convention one long enough.', updatedAt: 1 })];
    const executor = new MemoryReconciliationExecutor({
      ruleStore: ruleStore(),
      memoryService: new MemoryService(memoryMemoryStore(rows)),
      evidence: evidenceService([
        { conversationId: 'c1', text: 'we talked about conventions today' },
      ]),
      model: { extract: vi.fn(async () => Promise.reject(new Error('boom'))) },
      projectOrganizations: organizations(),
      now: () => NOW,
    });
    const result = await executor.run(PROJECT, { sinceMs: SINCE });
    expect(result.status).toBe('failed');
    expect(result.skipped).toEqual(['model_error:memory']);
  });
});

describe('buildReconciliationPrompt', () => {
  it('lists focus points and requires conversation-addressed citations', () => {
    const prompt = buildReconciliationPrompt(['build commands', 'coding conventions']);
    const user = prompt.user('- id=mmem_1 pinned :: Run pnpm test.', '## Conversation c1');
    expect(user).toContain('1. build commands');
    expect(user).toContain('2. coding conventions');
    expect(user).toContain('id=mmem_1 pinned :: Run pnpm test.');
    expect(prompt.system).toContain('Never archive a pinned memory');
    expect(prompt.system).toContain('conversationId');
    expect(prompt.system).toContain('{"ops":[]}');
  });
});
