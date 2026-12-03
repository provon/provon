import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { HandleGatewayRequestInput } from './dependencies.js';
import { executeGatewayAttemptsWithGate } from './parallel-checks-gate.js';
import { GUARDRAIL_STATE } from '../plugins/guardrails/state.js';
import { executeGatewayAttempts } from './attempt-execution.js';
vi.mock('./attempt-execution.js', () => ({ executeGatewayAttempts: vi.fn(async () => undefined) }));

beforeEach(() => vi.mocked(executeGatewayAttempts).mockReset().mockResolvedValue(undefined));
const decision = {
  pluginId: 'provon.guard.semantic',
  action: 'block',
  direction: 'input',
} as const;
function context(path = '/models'): GatewayPipelineContext {
  return {
    path,
    requestId: 'test',
    state: new Map(),
    attempts: [],
    request: new Request(`https://gateway.test${path}`),
  } as unknown as GatewayPipelineContext;
}
describe('parallel guardrail checks', () => {
  it('runs upstream directly when no gate exists', async () => {
    const ctx = context('/chat/completions');
    await executeGatewayAttemptsWithGate({} as HandleGatewayRequestInput, ctx, []);
    expect(executeGatewayAttempts).toHaveBeenCalledOnce();
    expect(ctx.state.get(GUARDRAIL_STATE.parallelChecks)).toBeUndefined();
    expect(ctx.state.get(GUARDRAIL_STATE.gateAbort)).toBeUndefined();
  });
  it('a barrier does not start the upstream until the pending gate allows', async () => {
    const ctx = context();
    let allow!: (result: { blocked: boolean }) => void;
    ctx.state.set(GUARDRAIL_STATE.slowGateEntries, [
      {
        source: 'guardrails',
        promise: new Promise((resolve) => {
          allow = resolve;
        }),
      },
    ]);
    const completion = executeGatewayAttemptsWithGate({} as HandleGatewayRequestInput, ctx, []);
    expect(executeGatewayAttempts).not.toHaveBeenCalled();
    allow({ blocked: false });
    await completion;
    expect(executeGatewayAttempts).toHaveBeenCalledOnce();
    expect(ctx.state.get(GUARDRAIL_STATE.parallelChecks)).toEqual({
      raced: false,
      barrierReason: 'unprotected_endpoint',
      failOpen: false,
    });
  });
  it('records an unexpected gate rejection as fail-open when no gate blocks', async () => {
    const ctx = context();
    ctx.state.set(GUARDRAIL_STATE.slowGateEntries, [
      { source: 'guardrails', promise: Promise.reject(new Error('unexpected')) },
    ]);
    await executeGatewayAttemptsWithGate({} as HandleGatewayRequestInput, ctx, []);
    expect(executeGatewayAttempts).toHaveBeenCalledOnce();
    expect(ctx.response).toBeUndefined();
    expect(ctx.state.get(GUARDRAIL_STATE.parallelChecks)).toEqual({
      raced: false,
      barrierReason: 'unprotected_endpoint',
      failOpen: true,
    });
  });
  it('records the transform barrier when an earlier decision changed the request', async () => {
    const ctx = context('/chat/completions');
    ctx.state.set(GUARDRAIL_STATE.decisions, [
      { pluginId: 'provon.guard.pii', action: 'transform', direction: 'input' },
    ]);
    ctx.state.set(GUARDRAIL_STATE.slowGateEntries, [
      { source: 'guardrails', promise: Promise.resolve({ blocked: true, decision }) },
    ]);
    await executeGatewayAttemptsWithGate({} as HandleGatewayRequestInput, ctx, []);
    expect(ctx.response?.status).toBe(409);
    expect(executeGatewayAttempts).not.toHaveBeenCalled();
    expect(ctx.state.get(GUARDRAIL_STATE.parallelChecks)).toEqual({
      raced: false,
      barrierReason: 'transform_rule',
      failOpen: false,
    });
  });
  it.each(['/chat/completions', '/responses', '/messages'])(
    'races supported endpoint %s and waits for gate before finishing',
    async (path) => {
      const ctx = context(path);
      let allow!: (result: { blocked: boolean }) => void;
      ctx.state.set(GUARDRAIL_STATE.slowGateEntries, [
        {
          source: 'guardrails',
          promise: new Promise((resolve) => {
            allow = resolve;
          }),
        },
      ]);
      let finished = false;
      const completion = executeGatewayAttemptsWithGate(
        {} as HandleGatewayRequestInput,
        ctx,
        [],
      ).then(() => {
        finished = true;
      });
      expect(executeGatewayAttempts).toHaveBeenCalledOnce();
      await Promise.resolve();
      expect(finished).toBe(false);
      allow({ blocked: false });
      await completion;
      expect(ctx.state.get(GUARDRAIL_STATE.parallelChecks)).toEqual({
        raced: true,
        barrierReason: null,
        failOpen: false,
      });
      expect((ctx.state.get(GUARDRAIL_STATE.gateAbort) as AbortController).signal.aborted).toBe(
        false,
      );
    },
  );
  it('aborts an already-started upstream when the racing gate blocks', async () => {
    const ctx = context('/chat/completions');
    let block!: (result: { blocked: boolean; decision: typeof decision }) => void;
    ctx.state.set(GUARDRAIL_STATE.slowGateEntries, [
      {
        source: 'guardrails',
        promise: new Promise((resolve) => {
          block = resolve;
        }),
      },
    ]);
    const completion = executeGatewayAttemptsWithGate({} as HandleGatewayRequestInput, ctx, []);
    expect(executeGatewayAttempts).toHaveBeenCalledOnce();
    block({ blocked: true, decision });
    await completion;
    expect(ctx.response?.status).toBe(409);
    expect((ctx.state.get(GUARDRAIL_STATE.gateAbort) as AbortController).signal.aborted).toBe(true);
    expect(ctx.state.get(GUARDRAIL_STATE.parallelChecks)).toEqual({
      raced: true,
      barrierReason: null,
      failOpen: false,
    });
  });
  it('propagates upstream failure when the gate allows', async () => {
    const ctx = context('/chat/completions');
    const error = new Error('upstream failed');
    vi.mocked(executeGatewayAttempts).mockRejectedValueOnce(error);
    ctx.state.set(GUARDRAIL_STATE.slowGateEntries, [
      { source: 'guardrails', promise: Promise.resolve({ blocked: false }) },
    ]);
    await expect(
      executeGatewayAttemptsWithGate({} as HandleGatewayRequestInput, ctx, []),
    ).rejects.toBe(error);
    expect(ctx.response).toBeUndefined();
  });
  it('does not lose a blocking decision when a neighboring gate rejects', async () => {
    const decision = {
      pluginId: 'provon.guard.semantic',
      action: 'block',
      direction: 'input',
    } as const;
    const ctx = {
      path: '/models',
      requestId: 'test',
      state: new Map(),
      attempts: [],
      request: new Request('https://gateway.test/models'),
    } as unknown as GatewayPipelineContext;
    ctx.state.set(GUARDRAIL_STATE.slowGateEntries, [
      { source: 'first', promise: Promise.resolve({ blocked: true, decision }) },
      { source: 'second', promise: Promise.reject(new Error('unexpected')) },
    ]);
    await executeGatewayAttemptsWithGate({} as HandleGatewayRequestInput, ctx, []);
    expect(ctx.response?.status).toBe(409);
    expect(executeGatewayAttempts).not.toHaveBeenCalled();
  });
});
