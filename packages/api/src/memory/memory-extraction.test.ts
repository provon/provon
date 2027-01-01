import { describe, expect, it, vi } from 'vitest';
import type { RuleStore, StoredRule } from '@provon/rules';
import { memoryRuleToCanonical, LEARN_OWNER, LEARN_BINDING_ID } from '@provon/memory/projection';
import { defaultMemoryRuleConfiguration, MEMORY_RULE_KEY } from '@provon/memory';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import { MemoryExtractionExecutor, MemoryModelUnavailableError } from './memory-extraction.js';
import { MemoryService } from './memory-service.js';
import type { MemoryRecord, MemoryStore } from '@provon/memory';

const ORG = 'org_1';
const PROJECT = 'p1';

function projectOrganizations() {
  return { resolveOrganizationId: vi.fn(async () => ORG) };
}

function fakeMemoryStore(): MemoryStore & { rows: MemoryRecord[] } {
  const rows: MemoryRecord[] = [];
  return {
    rows,
    insertMemory: vi.fn(async (record) => {
      rows.push(record);
      return record;
    }),
    getMemory: vi.fn(async () => null),
    findByFingerprint: vi.fn(async () => null),
    listMemories: vi.fn(async () => rows),
    updateMemory: vi.fn(async () => null),
    deleteMemory: vi.fn(async () => true),
  };
}

function ruleStore(rule: StoredRule['rule']): RuleStore {
  const entry: StoredRule = {
    owner: LEARN_OWNER,
    bindingId: LEARN_BINDING_ID,
    rule,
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

function canonicalPolicy(configuration = defaultMemoryRuleConfiguration()) {
  return memoryRuleToCanonical({
    id: 'mmrl_memory',
    key: MEMORY_RULE_KEY,
    status: 'enabled',
    configuration,
  });
}

function evidence(text: string): ConversationTrajectoryEvidence {
  return {
    conversationId: 'c1',
    events: [{ id: 'e1', content: { role: 'user', text } }],
  } as unknown as ConversationTrajectoryEvidence;
}

describe('MemoryExtractionExecutor', () => {
  it('extracts, grounds, and persists an accepted candidate', async () => {
    const store = fakeMemoryStore();
    const service = new MemoryService(store);
    const rules = ruleStore(canonicalPolicy());
    const organizations = projectOrganizations();
    const extract = vi.fn(async () =>
      JSON.stringify({
        memories: [
          {
            content: 'The team prefers pnpm over npm for all commands.',
            confidence: 0.92,
            citations: [{ excerpt: 'I always use pnpm instead of npm' }],
          },
        ],
      }),
    );
    const executor = new MemoryExtractionExecutor({
      ruleStore: rules,
      memoryService: service,
      evidence: {
        read: vi.fn(async () => evidence('I always use pnpm instead of npm and prefer Chinese.')),
      },
      model: { extract },
      projectOrganizations: organizations,
      now: () => 123,
    });

    const result = await executor.extractConversation(PROJECT, 'c1');
    expect(extract).toHaveBeenCalledTimes(1);
    expect(extract.mock.calls[0]![0]).toMatchObject({ projectId: PROJECT });
    expect(organizations.resolveOrganizationId).toHaveBeenCalledWith(PROJECT);
    expect(rules.listRules).toHaveBeenCalledWith(ORG, { owner: LEARN_OWNER, enabled: true });
    expect(result.created).toBe(1);
    expect(result.published).toBe(1);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]!.id).toMatch(/^mmem[0-9a-z]{13}$/);
    expect(store.rows[0]).toMatchObject({
      orgId: ORG,
      projectId: PROJECT,
      visibility: 'project',
    });
  });

  it('publishes nothing when the model returns no matching memories', async () => {
    const store = fakeMemoryStore();
    const executor = new MemoryExtractionExecutor({
      ruleStore: ruleStore(canonicalPolicy()),
      memoryService: new MemoryService(store),
      evidence: { read: vi.fn(async () => evidence('we wrote some code today and shipped it')) },
      model: { extract: vi.fn(async () => '{"memories":[]}') },
      projectOrganizations: projectOrganizations(),
    });
    const result = await executor.extractConversation(PROJECT, 'c1');
    expect(result.published).toBe(0);
    expect(result.skipped).toEqual([]);
    expect(store.rows).toHaveLength(0);
  });

  it('skips candidates that are not grounded or below the confidence floor', async () => {
    const store = fakeMemoryStore();
    const executor = new MemoryExtractionExecutor({
      ruleStore: ruleStore(canonicalPolicy()),
      memoryService: new MemoryService(store),
      evidence: { read: vi.fn(async () => evidence('a short unrelated conversation about lunch')) },
      model: {
        extract: vi.fn(async () =>
          JSON.stringify({
            memories: [
              {
                content: 'Some fabricated preference with no supporting evidence here.',
                confidence: 0.99,
                citations: [{ excerpt: 'deploy on kubernetes nightly cluster' }],
              },
              {
                content: 'Run the build before lunch every day.',
                confidence: 0.4,
                citations: [{ excerpt: 'a short unrelated conversation about lunch' }],
              },
            ],
          }),
        ),
      },
      projectOrganizations: projectOrganizations(),
    });
    const result = await executor.extractConversation(PROJECT, 'c1');
    expect(result.published).toBe(0);
    expect(store.rows).toHaveLength(0);
  });

  it('records a model failure and collects gateway spans', async () => {
    const trace = { traceId: 'trace-1', parentSpanId: 'memory-span' };
    const extract = vi.fn(async () => {
      throw new Error('model down');
    });
    const executor = new MemoryExtractionExecutor({
      ruleStore: ruleStore(canonicalPolicy()),
      memoryService: new MemoryService(fakeMemoryStore()),
      evidence: { read: vi.fn(async () => evidence('we wrote code and shipped a fix today')) },
      model: { extract },
      projectOrganizations: projectOrganizations(),
    });
    const failed = await executor.extractConversation(PROJECT, 'c1', { trace });
    expect(extract.mock.calls[0]![0]).toMatchObject({ trace });
    expect(failed.skipped).toContain('model_error:memory');

    const successful = vi.fn(async (input: { onTraceSpans?: (s: unknown[]) => void }) => {
      input.onTraceSpans?.([{ span_id: 'extract-genai' }]);
      return '{"memories":[]}';
    });
    const withSpans = new MemoryExtractionExecutor({
      ruleStore: ruleStore(canonicalPolicy()),
      memoryService: new MemoryService(fakeMemoryStore()),
      evidence: { read: vi.fn(async () => evidence('we wrote code and shipped a fix today')) },
      model: { extract: successful },
      projectOrganizations: projectOrganizations(),
    });
    const result = await withSpans.extractConversation(PROJECT, 'c1', { trace });
    expect(result.modelSpans.map((span) => span.span_id)).toEqual(['extract-genai']);
  });

  it('records a missing usable model as a configuration skip instead of a failure', async () => {
    const extract = vi.fn(async () => {
      throw new MemoryModelUnavailableError('no usable extraction model');
    });
    const executor = new MemoryExtractionExecutor({
      ruleStore: ruleStore(canonicalPolicy()),
      memoryService: new MemoryService(fakeMemoryStore()),
      evidence: { read: vi.fn(async () => evidence('we wrote code and shipped a fix today')) },
      model: { extract },
      projectOrganizations: projectOrganizations(),
    });
    const result = await executor.extractConversation(PROJECT, 'c1');
    expect(result.skipped).toEqual(['model_not_configured']);
  });

  it('does nothing when no enabled memory policy exists', async () => {
    const disabled = memoryRuleToCanonical({
      id: 'mmrl_memory',
      key: MEMORY_RULE_KEY,
      status: 'disabled',
      configuration: defaultMemoryRuleConfiguration(),
    });
    const model = { extract: vi.fn() };
    const executor = new MemoryExtractionExecutor({
      ruleStore: ruleStore(disabled),
      memoryService: new MemoryService(fakeMemoryStore()),
      evidence: { read: vi.fn() },
      model,
      projectOrganizations: projectOrganizations(),
    });
    const result = await executor.extractConversation(PROJECT, 'c1');
    expect(result.focusPoints).toBe(0);
    expect(model.extract).not.toHaveBeenCalled();
  });
});
