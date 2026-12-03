import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { SessionUser } from '@provon/tenancy/session-user';
import type { GatewaySettingsRecord } from '@provon/gateway/settings/schema';
import { createGatewaySettingsRoutes } from './routes.js';
import type { GatewaySettingsService } from './service.js';

const PROJECT_PATH = '/v1/projects/project_1/gateway';

function record(): GatewaySettingsRecord {
  return {
    projectId: 'project_1',
    enabled: true,
    config: { providers: [] },
    hasSecret: false,
    configuredProviders: [],
    lastError: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function createApp(overrides: Partial<GatewaySettingsService> = {}): {
  app: Hono;
  updateForUser: ReturnType<typeof vi.fn>;
} {
  const updateForUser = vi.fn(async () => record());
  const service = {
    getForUser: async () => record(),
    updateForUser,
    ...overrides,
  } as unknown as GatewaySettingsService;
  const app = new Hono();
  app.route(
    '/',
    createGatewaySettingsRoutes({
      sessionUserResolver: { resolve: async () => ({ id: 'user_1' }) as SessionUser },
      gateway: service,
    }),
  );
  return { app, updateForUser };
}

describe('gateway settings model policies', () => {
  it('previews an unsaved denylist without saving settings or executing a tool', async () => {
    const { app, updateForUser } = createApp();
    const response = await app.request(`${PROJECT_PATH}/guardrails/dry-run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        direction: 'input',
        target: 'tool_call',
        toolName: 'lookup',
        sample: { project: 'restricted' },
        expected: 'block',
        guardrails: {
          mode: 'enforce',
          rules: [
            {
              rule: 'tool_call_denylist',
              enabled: true,
              action: 'block',
              params: {
                rules: [{ tool: 'lookup', field: 'project', op: 'eq', value: 'restricted' }],
              },
            },
          ],
        },
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      preview: { outcome: 'blocked', matchesExpected: true },
    });
    expect(updateForUser).not.toHaveBeenCalled();
  });
  it.each([
    { target: 'tool_call', toolName: 'lookup', sample: '{invalid' },
    { target: 'tool_call', sample: {} },
    { target: 'unknown', sample: {} },
    { target: 'input', expected: 'invalid', sample: {} },
  ])('rejects invalid preview input %#', async (sample) => {
    const { app } = createApp();
    const response = await app.request(`${PROJECT_PATH}/guardrails/dry-run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ direction: 'input', ...sample }),
    });
    expect(response.status).toBe(400);
  });
  it('rejects an unknown rule at configuration write time', async () => {
    const { app, updateForUser } = createApp();
    const response = await app.request(`${PROJECT_PATH}/guardrails`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'enforce',
        rules: [{ rule: 'misspelled', enabled: true, action: 'block' }],
      }),
    });
    expect(response.status).toBe(400);
    expect(updateForUser).not.toHaveBeenCalled();
  });
  it('rejects a retired policy field on the settings write with a 400', async () => {
    const { app, updateForUser } = createApp();

    const response = await app.request(`${PROJECT_PATH}/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        config: {
          providers: [],
          modelPolicies: [
            {
              modelPattern: 'gpt-4o',
              primary: { provider: 'openai' },
              sameModelRecovery: { enabled: true, targets: [{ provider: 'openrouter' }] },
            },
          ],
        },
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: {
        code: 'INVALID_MODEL_POLICY',
        message: 'model policy rule 1: "sameModelRecovery" is not supported; use "fallbacks"',
        details: {},
      },
    });
    expect(updateForUser).not.toHaveBeenCalled();
  });

  it('rejects a fallback that names a model on the policy write with a 400', async () => {
    const { app, updateForUser } = createApp();

    const response = await app.request(`${PROJECT_PATH}/model-policies`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        modelPolicies: [
          {
            modelPattern: 'gpt-4o',
            primary: { provider: 'openai' },
            fallbacks: [{ provider: 'azure', gatewayModelId: 'gpt-4o' }],
          },
        ],
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: {
        code: 'INVALID_MODEL_POLICY',
        message:
          'model policy rule 1: fallback 1 "gatewayModelId" is not supported; use "substitutions"',
        details: {},
      },
    });
    expect(updateForUser).not.toHaveBeenCalled();
  });

  it('rejects an unsupported guardrail action on dry-run with a 400', async () => {
    const { app, updateForUser } = createApp();

    const response = await app.request(`${PROJECT_PATH}/guardrails/dry-run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        direction: 'input',
        sample: 'hello world',
        guardrails: {
          mode: 'enforce',
          rules: [
            {
              rule: 'same_tool_call',
              enabled: true,
              action: 'transform',
            },
          ],
        },
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: {
        code: 'INVALID_GUARDRAIL_RULE',
        message: expect.stringContaining("does not support action 'transform'"),
      },
    });
    expect(updateForUser).not.toHaveBeenCalled();
  });

  it('writes a normalized policy block through to the service', async () => {
    const { app, updateForUser } = createApp();

    const response = await app.request(`${PROJECT_PATH}/model-policies`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        modelPolicies: [
          {
            modelPattern: ' GPT-4O ',
            primary: { provider: 'OPENAI' },
            fallbacks: [{ provider: 'OpenRouter' }],
          },
        ],
      }),
    });

    expect(response.status).toBe(200);
    expect(updateForUser).toHaveBeenCalledWith(
      expect.anything(),
      'project_1',
      expect.objectContaining({
        config: expect.objectContaining({
          modelPolicies: [
            {
              id: 'gpt-4o',
              modelPattern: 'gpt-4o',
              primary: { provider: 'openai' },
              fallbacks: [{ provider: 'openrouter' }],
            },
          ],
        }),
      }),
    );
  });
});

describe('gateway guardrail profile', () => {
  it('returns configured guardrail plugins as a profile', async () => {
    const { app } = createApp({
      getForUser: async () => ({
        ...record(),
        config: {
          providers: [],
          guardrails: { mode: 'audit', parallelChecks: true },
          plugins: [
            {
              id: 'provon.guard.pii',
              enabled: true,
              config: { action: 'transform', categories: ['email'] },
            },
            {
              id: 'provon.guard.secret-leak',
              enabled: false,
              config: { action: 'block', categories: ['jwt'] },
            },
            { id: 'project.custom-plugin', enabled: true, config: { anything: true } },
          ],
        },
      }),
    });

    const response = await app.request(`${PROJECT_PATH}/guardrails`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      schema: 'provon.guardrails/v1',
      mode: 'audit',
      parallelChecks: true,
      rules: [
        {
          rule: 'pii',
          enabled: true,
          action: 'transform',
          params: { categories: ['email'] },
        },
        {
          rule: 'secret_leak',
          enabled: false,
          action: 'block',
          params: { categories: ['jwt'] },
        },
      ],
    });
  });

  it('replaces the whole profile and drops guardrails absent from the document', async () => {
    const { app, updateForUser } = createApp();

    const response = await app.request(`${PROJECT_PATH}/guardrails`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        schema: 'provon.guardrails/v1',
        mode: 'audit',
        rules: [
          {
            rule: 'pii',
            enabled: true,
            action: 'transform',
            params: { categories: ['email'] },
          },
        ],
      }),
    });

    expect(response.status).toBe(200);
    const call = updateForUser.mock.calls[0] as unknown as [
      unknown,
      string,
      { config: { plugins: unknown[]; guardrails: unknown } },
    ];
    expect(call[2].config.guardrails).toEqual({ mode: 'audit' });
    expect(call[2].config.plugins).toEqual([
      {
        id: 'provon.guard.pii',
        enabled: true,
        config: { action: 'transform', categories: ['email'] },
      },
    ]);
  });

  it('rejects a profile without mode and reports the failing path', async () => {
    const { app, updateForUser } = createApp();

    const response = await app.request(`${PROJECT_PATH}/guardrails`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rules: [] }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: {
        code: 'INVALID_GUARDRAIL_PROFILE',
        details: { path: 'mode' },
      },
    });
    expect(updateForUser).not.toHaveBeenCalled();
  });

  it('reports the failing rule path for invalid parameters', async () => {
    const { app, updateForUser } = createApp();

    const response = await app.request(`${PROJECT_PATH}/guardrails`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'audit',
        rules: [
          {
            rule: 'pii',
            enabled: true,
            action: 'transform',
            params: { categories: ['not-a-category'] },
          },
        ],
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: {
        code: 'INVALID_GUARDRAIL_RULE',
        details: { path: 'rules[0]' },
      },
    });
    expect(updateForUser).not.toHaveBeenCalled();
  });
});
