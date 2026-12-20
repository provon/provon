import { describe, expect, it, vi } from 'vitest';
import type { RuleStore, StoredRule } from '@provon/rules';
import { memoryRuleToCanonical, MEMORY_OWNER, MEMORY_BINDING_ID } from '@provon/memory/projection';
import { defaultMemoryRuleConfiguration, MEMORY_RULE_KEY } from '@provon/memory';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import { MemoryExtractionExecutor } from './memory-extraction.js';
import { MemoryService } from './memory-service.js';
import type { MemoryRecord, MemoryStore } from '@provon/memory';

function fakeMemoryStore(): MemoryStore & { rows: MemoryRecord[] } {
  const rows: MemoryRecord[] = [];
  return {
    rows,
    ensureProject: vi.fn(async () => {}),
    insertMemory: vi.fn(async (record) => {
      rows.push(record);
      return record;
    }),
    getMemory: vi.fn(async () => null),
    findByFingerprint: vi.fn(async () => null),
    listMemories: vi.fn(async () => rows),
    searchMemories: vi.fn(async () => rows),
    updateMemory: vi.fn(async () => null),
    deleteMemory: vi.fn(async () => true),
    findTombstonedFingerprints: vi.fn(async () => []),
  } as MemoryStore & { rows: unknown[] };
}

function ruleStore(rule: StoredRule['rule']): RuleStore {
  const entry: StoredRule = {
    owner: MEMORY_OWNER,
    bindingId: MEMORY_BINDING_ID,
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

function modelWith(extract: ReturnType<typeof vi.fn>, screen?: ReturnType<typeof vi.fn>) {
  return {
    extract,
    screen: screen ?? vi.fn(async () => JSON.stringify({ relevant: true, matchedIndexes: [] })),
  };
}

describe('MemoryExtractionExecutor two-stage pipeline', () => {
  it('screens relevant, then extracts, grounds, and persists a candidate', async () => {
    const store = fakeMemoryStore();
    const service = new MemoryService(store);
    const extract = vi.fn(async () =>
      JSON.stringify({
        memories: [
          {
            kind: 'user_preference',
            content: 'The user prefers pnpm over npm for all commands.',
            confidence: 0.92,
            citations: [{ excerpt: 'I always use pnpm instead of npm' }],
          },
        ],
      }),
    );
    const screen = vi.fn(async () => JSON.stringify({ relevant: true, matchedIndexes: [1] }));
    const executor = new MemoryExtractionExecutor({
      ruleStore: ruleStore(canonicalPolicy()),
      memoryService: service,
      evidence: {
        read: vi.fn(async () => evidence('I always use pnpm instead of npm and prefer Chinese.')),
      },
      model: modelWith(extract, screen),
      now: () => 123,
    });

    const result = await executor.extractConversation('p1', 'c1');
    expect(screen).toHaveBeenCalledTimes(1);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(result.screened).toBe(true);
    expect(result.relevant).toBe(true);
    expect(result.created).toBe(1);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]!.id).toMatch(/^mmem[0-9a-z]{13}$/);
  });

  it('skips extraction entirely when the screening model says irrelevant', async () => {
    const extract = vi.fn(async () => '{"memories":[]}');
    const screen = vi.fn(async () => JSON.stringify({ relevant: false, matchedIndexes: [] }));
    const executor = new MemoryExtractionExecutor({
      ruleStore: ruleStore(canonicalPolicy()),
      memoryService: new MemoryService(fakeMemoryStore()),
      evidence: {
        read: vi.fn(async () => evidence('just had lunch and talked about the weather')),
      },
      model: modelWith(extract, screen),
    });
    const result = await executor.extractConversation('p1', 'c1');
    expect(extract).not.toHaveBeenCalled();
    expect(result.skipped).toContain('filtered_irrelevant');
  });

  it('fails open to extraction when screening errors', async () => {
    const extract = vi.fn(async () => '{"memories":[]}');
    const screen = vi.fn(async () => {
      throw new Error('screen down');
    });
    const executor = new MemoryExtractionExecutor({
      ruleStore: ruleStore(canonicalPolicy()),
      memoryService: new MemoryService(fakeMemoryStore()),
      evidence: { read: vi.fn(async () => evidence('we wrote some code today and shipped it')) },
      model: modelWith(extract, screen),
    });
    const result = await executor.extractConversation('p1', 'c1');
    expect(extract).toHaveBeenCalledTimes(1);
    expect(result.skipped).toContain('filter_error');
  });

  it('skips candidates that are not grounded or below confidence', async () => {
    const config = defaultMemoryRuleConfiguration();
    const store = fakeMemoryStore();
    const executor = new MemoryExtractionExecutor({
      ruleStore: ruleStore(canonicalPolicy(config)),
      memoryService: new MemoryService(store),
      evidence: { read: vi.fn(async () => evidence('a short unrelated conversation about lunch')) },
      model: modelWith(
        vi.fn(async () =>
          JSON.stringify({
            memories: [
              {
                kind: 'user_preference',
                content: 'Some fabricated preference with no supporting evidence here.',
                confidence: 0.99,
                citations: [{ excerpt: 'deploy on kubernetes nightly cluster' }],
              },
            ],
          }),
        ),
      ),
    });
    const result = await executor.extractConversation('p1', 'c1');
    expect(result.published).toBe(0);
    expect(store.rows).toHaveLength(0);
  });

  it('forwards the trace context and collects gateway spans from both model calls', async () => {
    const trace = { traceId: 'trace-1', parentSpanId: 'memory-span' };
    const screen = vi.fn(async (input: { onTraceSpans?: (s: unknown[]) => void }) => {
      input.onTraceSpans?.([{ span_id: 'screen-genai' }]);
      return JSON.stringify({ relevant: true, matchedIndexes: [] });
    });
    const extract = vi.fn(async (input: { onTraceSpans?: (s: unknown[]) => void }) => {
      input.onTraceSpans?.([{ span_id: 'extract-genai' }]);
      return '{"memories":[]}';
    });
    const executor = new MemoryExtractionExecutor({
      ruleStore: ruleStore(canonicalPolicy()),
      memoryService: new MemoryService(fakeMemoryStore()),
      evidence: { read: vi.fn(async () => evidence('we wrote code and shipped a fix today')) },
      model: { extract, screen },
    });

    const result = await executor.extractConversation('p1', 'c1', { trace });

    expect(screen.mock.calls[0]![0]).toMatchObject({ trace });
    expect(extract.mock.calls[0]![0]).toMatchObject({ trace });
    expect(result.modelSpans.map((span) => span.span_id)).toEqual([
      'screen-genai',
      'extract-genai',
    ]);
  });

  it('does nothing when no enabled memory policy exists', async () => {
    const disabled = memoryRuleToCanonical({
      id: 'mmrl_memory',
      key: MEMORY_RULE_KEY,
      status: 'disabled',
      configuration: defaultMemoryRuleConfiguration(),
    });
    const model = modelWith(vi.fn());
    const executor = new MemoryExtractionExecutor({
      ruleStore: ruleStore(disabled),
      memoryService: new MemoryService(fakeMemoryStore()),
      evidence: { read: vi.fn() },
      model,
    });
    const result = await executor.extractConversation('p1', 'c1');
    expect(result.focusPoints).toBe(0);
    expect(model.screen).not.toHaveBeenCalled();
  });
});
