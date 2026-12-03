import { env } from 'cloudflare:workers';
import { evictDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type {
  McpDecisionScope,
  McpRuntimeStateOp,
  McpToolAuthorization,
} from '../../platform/mcp/runtime-state.js';

/**
 * Runs against real Durable Object storage in workerd.
 *
 * The Worker tool gateway forbids process-local Maps as session/rate state: the
 * whole point of this DO is that its fixed-window rate bucket and its
 * per-principal authorization snapshot survive across requests, isolates and
 * eviction. These assertions dispatch to the same key as two independent
 * requests and assert the state carried over.
 */
function stateStub(name: string): DurableObjectStub {
  const namespace = env.PROVON_MCP_RUNTIME_STATE;
  return namespace.get(namespace.idFromName(name));
}

async function dispatch(stub: DurableObjectStub, op: McpRuntimeStateOp): Promise<unknown> {
  const response = await stub.fetch('https://provon.internal/mcp-runtime-state', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(op),
  });
  return response.json();
}

const invokeScope: McpDecisionScope = { kind: 'invoke', toolName: 'getWeather' };

function rateOp(nowMs: number, limit: number): McpRuntimeStateOp {
  return {
    op: 'consumeRateAndReadDecision',
    principalKey: 'api_key:key',
    policyVersion: 1,
    scope: invokeScope,
    rate: { key: 'api_key:key:getWeather', nowMs, windowMs: 60_000, limit },
  };
}

describe('McpRuntimeStateDurableObject in workerd', () => {
  it('carries the fixed-window rate bucket across two independent requests', async () => {
    const stub = stateStub('project_rate');

    const first = (await dispatch(stub, rateOp(1_000, 2))) as { allowed: boolean };
    const second = (await dispatch(stub, rateOp(1_000, 2))) as { allowed: boolean };
    const third = (await dispatch(stub, rateOp(1_000, 2))) as {
      allowed: boolean;
      retryAfterMs: number;
    };

    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);
    expect(third.allowed).toBe(false);
    expect(third.retryAfterMs).toBe(60_000);
  });

  it('rolls the fixed window after windowMs elapse', async () => {
    const stub = stateStub('project_rate_roll');

    expect(await dispatch(stub, rateOp(1_000, 1))).toMatchObject({ allowed: true });
    expect(await dispatch(stub, rateOp(1_000, 1))).toMatchObject({ allowed: false });
    // Next window.
    expect(await dispatch(stub, rateOp(61_000, 1))).toMatchObject({ allowed: true });
  });

  it('adopts a decision and invalidates it when the policy revision changes', async () => {
    const stub = stateStub('project_snapshot');
    const authorization: McpToolAuthorization = {
      outcome: 'allow',
      allTools: false,
      toolNames: ['getWeather'],
    };

    // First request: nothing cached -> null decision.
    const missing = (await dispatch(stub, {
      op: 'readDecision',
      principalKey: 'api_key:key_3',
      policyVersion: 1,
      scope: invokeScope,
    })) as { decision: unknown };
    expect(missing.decision).toBeNull();

    // Adjudication adopts the decision at policy revision 1.
    await dispatch(stub, {
      op: 'adoptDecision',
      principalKey: 'api_key:key_3',
      policyVersion: 1,
      scope: invokeScope,
      authorization,
      nowMs: 1_000,
    });

    // Second request at the same revision: cached decision.
    const fresh = (await dispatch(stub, {
      op: 'readDecision',
      principalKey: 'api_key:key_3',
      policyVersion: 1,
      scope: invokeScope,
    })) as { decision: McpToolAuthorization };
    expect(fresh.decision).toEqual(authorization);

    // A policy bump invalidates the snapshot.
    const stale = (await dispatch(stub, {
      op: 'readDecision',
      principalKey: 'api_key:key_3',
      policyVersion: 2,
      scope: invokeScope,
    })) as { decision: unknown };
    expect(stale.decision).toBeNull();
  });

  it('keeps the rate bucket across Durable Object eviction', async () => {
    const stub = stateStub('project_evict');
    await dispatch(stub, rateOp(Date.now(), 1));

    await evictDurableObject(stub);

    // After eviction the second request in the window must still be rejected:
    // the count is durable, not a process Map.
    const after = (await dispatch(stub, rateOp(Date.now(), 1))) as { allowed: boolean };
    expect(after.allowed).toBe(false);
  });
});
