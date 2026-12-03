import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GatewayPluginConfig } from '@provon/gateway/settings/schema';
import type { GatewayServiceRequestInput } from '../../proxy/service-dependencies.js';
import { createGatewayInputGuardrailPlugin } from './input.js';
import { configuredGuardrailPlugins, guardrailDecisionsOf, GUARDRAIL_STATE } from './state.js';
import { GATEWAY_PLUGIN_STATE } from '../state.js';
import { guardrailVerdictCache } from './verdict-cache.js';

beforeEach(() => guardrailVerdictCache(JSON.stringify(['orgtest', 'protest'])).clear());
const rule = (
  id: string,
  config: Record<string, unknown>,
  priority?: number,
): GatewayPluginConfig => ({ id, enabled: true, config, priority });
function context(body: Record<string, unknown>, parallelChecks = false): GatewayPipelineContext {
  const bodyText = JSON.stringify(body);
  const ctx = {
    request: new Request('https://gateway.test/chat/completions', {
      method: 'POST',
      body: bodyText,
    }),
    path: '/chat/completions',
    requestId: 'test',
    requestBodyText: bodyText,
    startedAtMs: 0,
    attempts: [],
    state: new Map(),
    requestContext: { organizationId: 'orgtest', projectId: 'protest', actor: { type: 'system' } },
    parsedRequest: { body, bodyText },
  } as unknown as GatewayPipelineContext;
  ctx.state.set(GATEWAY_PLUGIN_STATE.observability, {
    guardrails: { mode: 'enforce', parallelChecks },
  });
  return ctx;
}
function input(
  rules: GatewayPluginConfig[],
  chat = vi.fn(async () => ({ content: '{"verdict":"allow"}' })),
) {
  const tasks: Promise<void>[] = [];
  return {
    tasks,
    chat,
    value: {
      opts: {
        plugins: rules,
        modelInvoker: { chat, decide: chat, resolveDefaultDecisionModel: async () => null },
      },
      now: Date.now,
      runBackgroundTask: (task) => {
        tasks.push(task);
      },
    } as GatewayServiceRequestInput,
  };
}
describe('single Guardrails input integration', () => {
  it.each(['open', 'closed'] as const)(
    'no model invoker preserves the %s failure policy without background work',
    async (onCheckerError) => {
      const i = input([
        rule('provon.guard.content-safety', { model: 'safety', action: 'block', onCheckerError }),
      ]);
      delete i.value.opts.modelInvoker;
      const ctx = context({ messages: [{ role: 'user', content: 'sample' }] });
      await createGatewayInputGuardrailPlugin(i.value).phases.preflight!(ctx);
      expect(guardrailDecisionsOf(ctx)).toMatchObject([
        {
          action: onCheckerError === 'open' ? 'audit' : 'block',
          evidence: { 'provon.guard.content_safety.reason': 'content_safety_checker_unavailable' },
        },
      ]);
      expect(i.chat).not.toHaveBeenCalled();
      expect(i.tasks).toEqual([]);
    },
  );
  it.each(['missing', 'off'] as const)('is a no-op when configuration is %s', async (mode) => {
    const i = input([rule('provon.guard.content-safety', { action: 'block', model: 'safety' })]);
    const ctx = context({ messages: [{ role: 'user', content: 'sample' }] }, true);
    if (mode === 'missing') ctx.state.delete(GATEWAY_PLUGIN_STATE.observability);
    else
      ctx.state.set(GATEWAY_PLUGIN_STATE.observability, {
        guardrails: { mode: 'off', parallelChecks: true },
      });
    const original = ctx.requestBodyText;
    await createGatewayInputGuardrailPlugin(i.value).phases.preflight!(ctx);
    expect(ctx.requestBodyText).toBe(original);
    expect(guardrailDecisionsOf(ctx)).toEqual([]);
    expect(i.chat).not.toHaveBeenCalled();
    expect(i.tasks).toEqual([]);
    expect(ctx.state.get(GUARDRAIL_STATE.slowGateEntries)).toBeUndefined();
  });
  it('does not evaluate rules after an existing block', async () => {
    const i = input([
      rule('provon.guard.pii', { action: 'transform' }),
      rule('provon.guard.content-safety', { model: 'safety' }),
    ]);
    const ctx = context({ messages: [{ role: 'user', content: 'ada@example.com' }] });
    const decision = {
      pluginId: 'provon.guard.word-list',
      action: 'block',
      direction: 'input',
    } as const;
    ctx.state.set(GUARDRAIL_STATE.decisions, [decision]);
    const original = ctx.requestBodyText;
    await createGatewayInputGuardrailPlugin(i.value).phases.preflight!(ctx);
    expect(guardrailDecisionsOf(ctx)).toEqual([decision]);
    expect(ctx.requestBodyText).toBe(original);
    expect(i.chat).not.toHaveBeenCalled();
  });
  it('project disable actually prevents model evaluation and gate registration', async () => {
    const deployment = rule('provon.guard.content-safety', { action: 'block', model: 'safety' });
    const i = input([deployment]);
    const ctx = context({ messages: [{ role: 'user', content: 'sample' }] }, true);
    ctx.runtimeSnapshot = { plugins: [{ ...deployment, enabled: false }] } as never;
    await createGatewayInputGuardrailPlugin(i.value).phases.preflight!(ctx);
    expect(i.chat).not.toHaveBeenCalled();
    expect(guardrailDecisionsOf(ctx)).toEqual([]);
    expect(ctx.state.get(GUARDRAIL_STATE.slowGateEntries)).toBeUndefined();
  });
  it('project override uses the replacement model and audit action', async () => {
    const chat = vi.fn(async () => ({ content: '{"verdict":"block","category":"harassment"}' }));
    const i = input(
      [rule('provon.guard.content-safety', { model: 'deployment', action: 'block' })],
      chat,
    );
    const ctx = context({ messages: [{ role: 'user', content: 'sample' }] }, true);
    ctx.runtimeSnapshot = {
      plugins: [
        rule('provon.guard.content-safety', { model: 'project', action: 'audit', caching: false }),
      ],
    } as never;
    await createGatewayInputGuardrailPlugin(i.value).phases.preflight!(ctx);
    await Promise.all(i.tasks);
    expect(chat).toHaveBeenCalledOnce();
    expect(chat).toHaveBeenCalledWith(expect.objectContaining({ model: 'project' }));
    expect(guardrailDecisionsOf(ctx)).toMatchObject([{ action: 'audit' }]);
    expect(ctx.state.get(GUARDRAIL_STATE.slowGateEntries)).toBeUndefined();
  });
  it('applies Unicode transforms to text, UTF-8 bytes and parsed body consistently', async () => {
    const i = input([rule('provon.guard.word-list', { action: 'transform', words: ['内部词'] })]);
    const ctx = context({ messages: [{ role: 'user', content: '你好，内部词，请改写' }] });
    await createGatewayInputGuardrailPlugin(i.value).phases.preflight!(ctx);
    expect(ctx.requestBodyText).not.toContain('内部词');
    expect(ctx.requestBodyText).toContain('你好');
    expect(new TextDecoder().decode(ctx.requestBodyBytes)).toBe(ctx.requestBodyText);
    expect(ctx.requestBodyBytes?.byteLength).toBe(
      new TextEncoder().encode(ctx.requestBodyText).byteLength,
    );
    expect(ctx.parsedRequest?.body).toEqual(JSON.parse(ctx.requestBodyText));
    expect(guardrailDecisionsOf(ctx)).toMatchObject([{ action: 'transform' }]);
  });
  it('scopes cached verdicts by project and organization across request contexts', async () => {
    const chat = vi.fn(async () => ({ content: '{"verdict":"block","category":"harassment"}' }));
    const i = input(
      [rule('provon.guard.content-safety', { model: 'safety', action: 'block' })],
      chat,
    );
    const plugin = createGatewayInputGuardrailPlugin(i.value);
    const body = { messages: [{ role: 'user', content: 'scope isolation sample' }] };
    const first = context(body),
      repeated = context(body),
      otherProject = context(body),
      otherOrg = context(body);
    otherProject.requestContext = { ...otherProject.requestContext!, projectId: 'proother' };
    otherOrg.requestContext = { ...otherOrg.requestContext!, organizationId: 'orgother' };
    guardrailVerdictCache(JSON.stringify(['orgtest', 'proother'])).clear();
    guardrailVerdictCache(JSON.stringify(['orgother', 'protest'])).clear();
    for (const ctx of [first, repeated, otherProject, otherOrg])
      await plugin.phases.preflight!(ctx);
    expect(chat).toHaveBeenCalledTimes(3);
    expect(guardrailDecisionsOf(first)[0]?.evidence?.['provon.guard.cached']).toBeUndefined();
    expect(guardrailDecisionsOf(repeated)[0]?.evidence?.['provon.guard.cached']).toBe(true);
    expect(
      guardrailDecisionsOf(otherProject)[0]?.evidence?.['provon.guard.cached'],
    ).toBeUndefined();
    expect(guardrailDecisionsOf(otherOrg)[0]?.evidence?.['provon.guard.cached']).toBeUndefined();
  });
  it('appends a gate result once without discarding earlier audit decisions', async () => {
    const chat = vi.fn(async () => ({ content: '{"verdict":"block","category":"harassment"}' }));
    const i = input(
      [
        rule('provon.guard.pii', { action: 'audit' }, 200),
        rule(
          'provon.guard.content-safety',
          { action: 'block', model: 'safety', caching: false },
          100,
        ),
      ],
      chat,
    );
    const ctx = context({ messages: [{ role: 'user', content: 'ada@example.com' }] }, true);
    await createGatewayInputGuardrailPlugin(i.value).phases.preflight!(ctx);
    const entries = ctx.state.get(GUARDRAIL_STATE.slowGateEntries) as {
      promise: Promise<{ blocked: boolean }>;
    }[];
    expect(entries).toHaveLength(1);
    await entries[0]!.promise;
    await entries[0]!.promise;
    expect(guardrailDecisionsOf(ctx).map((decision) => decision.action)).toEqual([
      'audit',
      'block',
    ]);
  });
  it('updates request text, bytes and parsed metadata after a real transform', async () => {
    const i = input([
      rule('provon.guard.max-completion-tokens', { action: 'transform', limit: 10 }),
    ]);
    const ctx = context({
      model: 'model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
    });
    await createGatewayInputGuardrailPlugin(i.value).phases.preflight!(ctx);
    expect(JSON.parse(ctx.requestBodyText).max_tokens).toBe(10);
    expect(new TextDecoder().decode(ctx.requestBodyBytes)).toBe(ctx.requestBodyText);
    expect(ctx.parsedRequest?.body?.max_tokens).toBe(10);
    expect(guardrailDecisionsOf(ctx)).toMatchObject([{ action: 'transform' }]);
  });
  it('injects identity once without knowing the configured model-rule kind', async () => {
    const i = input([rule('provon.guard.content-safety', { action: 'block', model: 'safety' })]);
    const ctx = context({ messages: [{ role: 'user', content: 'sample' }] });
    await createGatewayInputGuardrailPlugin(i.value).phases.preflight!(ctx);
    expect(i.chat).toHaveBeenCalledWith(
      expect.objectContaining({ requestContext: ctx.requestContext }),
    );
    expect(guardrailDecisionsOf(ctx)).toEqual([]);
  });
  it('registers a delayed audit without gating input', async () => {
    let approve!: (value: { content: string }) => void;
    const chat = vi.fn(
      () =>
        new Promise<{ content: string }>((resolve) => {
          approve = resolve;
        }),
    );
    const i = input(
      [rule('provon.guard.content-safety', { action: 'audit', model: 'safety' })],
      chat,
    );
    const ctx = context({ messages: [{ role: 'user', content: 'sample' }] });
    await createGatewayInputGuardrailPlugin(i.value).phases.preflight!(ctx);
    expect(ctx.state.get(GUARDRAIL_STATE.slowGateEntries)).toBeUndefined();
    expect(i.tasks).toHaveLength(1);
    expect(guardrailDecisionsOf(ctx)).toEqual([]);
    await vi.waitFor(() => expect(chat).toHaveBeenCalledOnce());
    approve({ content: '{"verdict":"block","category":"harassment"}' });
    await Promise.all(i.tasks);
    expect(guardrailDecisionsOf(ctx)).toMatchObject([{ action: 'audit', category: 'harassment' }]);
  });
  it('attaches the ordered blocking remainder to one parallel-checks gate', async () => {
    let approve!: (value: { content: string }) => void;
    const chat = vi.fn(
      () =>
        new Promise<{ content: string }>((resolve) => {
          approve = resolve;
        }),
    );
    const i = input(
      [rule('provon.guard.content-safety', { action: 'block', model: 'safety' })],
      chat,
    );
    const ctx = context({ messages: [{ role: 'user', content: 'sample' }] }, true);
    await createGatewayInputGuardrailPlugin(i.value).phases.preflight!(ctx);
    const entries = ctx.state.get(GUARDRAIL_STATE.slowGateEntries) as {
      source: string;
      promise: Promise<{ blocked: boolean }>;
    }[];
    expect(entries).toHaveLength(1);
    expect(entries[0]!.source).toBe('guardrails');
    await vi.waitFor(() => expect(chat).toHaveBeenCalledOnce());
    approve({ content: '{"verdict":"block","category":"harassment"}' });
    expect((await entries[0]!.promise).blocked).toBe(true);
    expect(guardrailDecisionsOf(ctx)[0]?.action).toBe('block');
  });
  it('uses project disable/override for all input and output consumers', () => {
    const deployment = rule('provon.guard.pii', {
      action: 'transform',
      redactionMode: 'pseudonymization',
    });
    const i = input([
      deployment,
      rule('provon.guard.content-safety', { action: 'block', model: 'deployment' }),
    ]);
    const ctx = context({});
    ctx.runtimeSnapshot = {
      plugins: [
        { ...deployment, enabled: false },
        rule('provon.guard.content-safety', { action: 'audit', model: 'project' }),
      ],
    } as never;
    expect(configuredGuardrailPlugins(i.value, ctx)).toEqual([
      rule('provon.guard.content-safety', { action: 'audit', model: 'project' }),
    ]);
  });
});
