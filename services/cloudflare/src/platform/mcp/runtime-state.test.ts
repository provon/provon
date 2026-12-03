import { describe, expect, it } from 'vitest';
import {
  McpRuntimeStateStorage,
  createMcpRuntimeStateClient,
  type McpRuntimeStorage,
  type McpRuntimeTransaction,
  type McpToolAuthorization,
} from './runtime-state.js';

/** In-memory Durable Object storage double; transactions commit atomically. */
class InMemoryStorage implements McpRuntimeStorage {
  private map = new Map<string, unknown>();

  async transaction<T>(fn: (tx: McpRuntimeTransaction) => Promise<T>): Promise<T> {
    const pending = new Map<string, unknown>();
    const deleted = new Set<string>();
    const snapshot = new Map(this.map);
    const tx: McpRuntimeTransaction = {
      async get<T>(key: string): Promise<T | undefined> {
        if (pending.has(key)) return pending.get(key) as T | undefined;
        return snapshot.get(key) as T | undefined;
      },
      async put(values: Record<string, unknown>): Promise<void> {
        for (const [k, v] of Object.entries(values)) {
          pending.set(k, v);
          deleted.delete(k);
        }
      },
    };
    const result = await fn(tx);
    for (const [k, v] of pending) this.map.set(k, v);
    for (const k of deleted) this.map.delete(k);
    return result;
  }
}

const allowAll: McpToolAuthorization = { outcome: 'allow', allTools: true, toolNames: [] };
const readScope = { kind: 'read' } as const;
const invokeScope = (toolName: string) => ({ kind: 'invoke', toolName }) as const;

describe('McpRuntimeStateStorage', () => {
  it('returns no decision before adopt and the cached authorization at the same revision', async () => {
    const storage = new InMemoryStorage();
    const state = new McpRuntimeStateStorage(storage);

    const missing = await state.handle({
      op: 'readDecision',
      principalKey: 'api_key:k1',
      policyVersion: 3,
      scope: readScope,
    });
    expect(missing).toEqual({ decision: null });

    await state.handle({
      op: 'adoptDecision',
      principalKey: 'api_key:k1',
      policyVersion: 3,
      scope: readScope,
      authorization: allowAll,
      nowMs: 1_000,
    });

    const fresh = await state.handle({
      op: 'readDecision',
      principalKey: 'api_key:k1',
      policyVersion: 3,
      scope: readScope,
    });
    expect(fresh).toEqual({ decision: allowAll });

    // A newer revision invalidates the snapshot.
    const stale = await state.handle({
      op: 'readDecision',
      principalKey: 'api_key:k1',
      policyVersion: 4,
      scope: readScope,
    });
    expect(stale).toEqual({ decision: null });
  });

  it('keeps read and per-tool invoke decisions in separate snapshots', async () => {
    const storage = new InMemoryStorage();
    const state = new McpRuntimeStateStorage(storage);

    await state.handle({
      op: 'adoptDecision',
      principalKey: 'user:u1',
      policyVersion: 1,
      scope: readScope,
      authorization: { outcome: 'allow', allTools: false, toolNames: ['a', 'b'] },
      nowMs: 0,
    });
    await state.handle({
      op: 'adoptDecision',
      principalKey: 'user:u1',
      policyVersion: 1,
      scope: invokeScope('blocked'),
      authorization: { outcome: 'deny', reason: 'explicit_deny' },
      nowMs: 0,
    });

    const read = await state.handle({
      op: 'readDecision',
      principalKey: 'user:u1',
      policyVersion: 1,
      scope: readScope,
    });
    expect(read).toEqual({
      decision: { outcome: 'allow', allTools: false, toolNames: ['a', 'b'] },
    });

    const invoke = await state.handle({
      op: 'readDecision',
      principalKey: 'user:u1',
      policyVersion: 1,
      scope: invokeScope('blocked'),
    });
    expect(invoke).toEqual({
      decision: { outcome: 'deny', reason: 'explicit_deny' },
    });
  });

  it('consumes the rate window and reads the decision in one transaction', async () => {
    const storage = new InMemoryStorage();
    const state = new McpRuntimeStateStorage(storage);
    const windowMs = 60_000;
    const limit = 3;

    for (let i = 0; i < limit; i++) {
      const result = await state.handle({
        op: 'consumeRateAndReadDecision',
        principalKey: 'api_key:k1',
        policyVersion: 9,
        scope: invokeScope('tool'),
        rate: { key: 'api_key:k1:tool', nowMs: 1_000, windowMs, limit },
      });
      expect(result).toMatchObject({ allowed: true, decision: null });
    }

    const blocked = await state.handle({
      op: 'consumeRateAndReadDecision',
      principalKey: 'api_key:k1',
      policyVersion: 9,
      scope: invokeScope('tool'),
      rate: { key: 'api_key:k1:tool', nowMs: 1_000, windowMs, limit },
    });
    expect(blocked).toMatchObject({ allowed: false, retryAfterMs: 60_000 });

    // Adopting a decision does not reset the window; the next call is still
    // blocked but now returns the cached decision.
    await state.handle({
      op: 'adoptDecision',
      principalKey: 'api_key:k1',
      policyVersion: 9,
      scope: invokeScope('tool'),
      authorization: allowAll,
      nowMs: 1_000,
    });
    const blockedWithDecision = await state.handle({
      op: 'consumeRateAndReadDecision',
      principalKey: 'api_key:k1',
      policyVersion: 9,
      scope: invokeScope('tool'),
      rate: { key: 'api_key:k1:tool', nowMs: 1_000, windowMs, limit },
    });
    expect(blockedWithDecision).toMatchObject({ allowed: false, decision: allowAll });

    // A different tool key is unaffected; its window rolls independently.
    const other = await state.handle({
      op: 'consumeRateAndReadDecision',
      principalKey: 'api_key:k1',
      policyVersion: 9,
      scope: invokeScope('other'),
      rate: { key: 'api_key:k1:other', nowMs: 1_000, windowMs, limit },
    });
    expect(other).toMatchObject({ allowed: true });

    // Window rolled over.
    const rolled = await state.handle({
      op: 'consumeRateAndReadDecision',
      principalKey: 'api_key:k1',
      policyVersion: 9,
      scope: invokeScope('tool'),
      rate: { key: 'api_key:k1:tool', nowMs: 1_000 + windowMs, windowMs, limit },
    });
    expect(rolled).toMatchObject({ allowed: true, decision: allowAll });
  });
});

describe('createMcpRuntimeStateClient', () => {
  it('narrows the dispatcher result types per operation', async () => {
    const storage = new InMemoryStorage();
    const state = new McpRuntimeStateStorage(storage);
    const client = createMcpRuntimeStateClient({
      dispatch: async (_key, op) => state.handle(op),
    });

    await client.adoptDecision({
      projectId: 'p1',
      principalKey: 'api_key:k1',
      policyVersion: 1,
      scope: invokeScope('x'),
      authorization: { outcome: 'allow', allTools: true, toolNames: [] },
      nowMs: 0,
    });
    const decision = await client.readDecision({
      projectId: 'p1',
      principalKey: 'api_key:k1',
      policyVersion: 1,
      scope: invokeScope('x'),
    });
    expect(decision).toEqual(allowAll);

    const merged = await client.consumeRateAndReadDecision({
      projectId: 'p1',
      principalKey: 'api_key:k1',
      policyVersion: 1,
      scope: invokeScope('x'),
      rate: { key: 'api_key:k1:x', nowMs: 0, windowMs: 60_000, limit: 1 },
    });
    expect(merged.rate.allowed).toBe(true);
    expect(merged.decision).toEqual(allowAll);
  });
});
