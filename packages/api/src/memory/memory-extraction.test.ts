import { describe, expect, it, vi } from 'vitest';
import type { RuleStore, StoredRule } from '@provon/rules';
import { memoryRuleToCanonical, MEMORY_OWNER, MEMORY_BINDING_ID } from '@provon/memory/projection';
import { defaultMemoryRuleConfiguration } from '@provon/memory';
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
    expireMemories: vi.fn(async () => 0),
  } as MemoryStore & { rows: unknown[] };
}

function ruleStore(rule: StoredRule['rule']): RuleStore {
  return {
    listRules: vi.fn(async () => [
      {
        owner: MEMORY_OWNER,
        bindingId: MEMORY_BINDING_ID,
        rule,
        revision: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    ]),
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

function evidence(text: string): ConversationTrajectoryEvidence {
  return {
    conversationId: 'c1',
    events: [{ content: { role: 'user', text } }],
  } as unknown as ConversationTrajectoryEvidence;
}

describe('MemoryExtractionExecutor', () => {
  it('extracts, grounds, and persists a high-confidence candidate', async () => {
    const config = defaultMemoryRuleConfiguration('user-preferences');
    const canonical = memoryRuleToCanonical({
      id: 'mmrl_user',
      key: 'user-preferences',
      status: 'enabled',
      configuration: config,
    });
    const store = fakeMemoryStore();
    const service = new MemoryService(store);
    const model = {
      extract: vi.fn(async () =>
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
      ),
    };
    const executor = new MemoryExtractionExecutor({
      ruleStore: ruleStore(canonical),
      memoryService: service,
      evidence: {
        read: vi.fn(async () => evidence('I always use pnpm instead of npm and prefer Chinese.')),
      },
      model,
      now: () => 123,
    });

    const result = await executor.extractConversation('p1', 'c1');
    expect(result.rulesRun).toBe(1);
    expect(result.created).toBe(1);
    expect(model.extract).toHaveBeenCalledTimes(1);
    expect(store.rows).toHaveLength(1);
  });

  it('skips candidates that are not grounded or below confidence', async () => {
    const config = { ...defaultMemoryRuleConfiguration('user-preferences'), minConfidence: 0.8 };
    const canonical = memoryRuleToCanonical({
      id: 'mmrl_user',
      key: 'user-preferences',
      status: 'enabled',
      configuration: config,
    });
    const store = fakeMemoryStore();
    const executor = new MemoryExtractionExecutor({
      ruleStore: ruleStore(canonical),
      memoryService: new MemoryService(store),
      evidence: { read: vi.fn(async () => evidence('a short unrelated conversation about lunch')) },
      model: {
        extract: vi.fn(async () =>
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
      },
    });
    const result = await executor.extractConversation('p1', 'c1');
    expect(result.published).toBe(0);
    expect(store.rows).toHaveLength(0);
  });

  it('applies the keyword gate before calling the model', async () => {
    const config = {
      ...defaultMemoryRuleConfiguration('project-conventions'),
      keywords: ['deploy'],
    };
    const canonical = memoryRuleToCanonical({
      id: 'mmrl_conv',
      key: 'project-conventions',
      status: 'enabled',
      configuration: config,
    });
    const model = { extract: vi.fn(async () => '{"memories":[]}') };
    const executor = new MemoryExtractionExecutor({
      ruleStore: ruleStore(canonical),
      memoryService: new MemoryService(fakeMemoryStore()),
      evidence: { read: vi.fn(async () => evidence('we wrote some code today')) },
      model,
    });
    const result = await executor.extractConversation('p1', 'c1');
    expect(model.extract).not.toHaveBeenCalled();
    expect(result.skipped.some((reason) => reason.startsWith('keyword_mismatch'))).toBe(true);
  });
});
