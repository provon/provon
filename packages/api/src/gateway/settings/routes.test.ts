import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import type { SessionUser } from '@provon/tenancy/session-user';
import type { GatewaySettingsRecord } from '@provon/gateway/settings/schema';
import type { RulesDocument, RulesService } from '../../rules/rules-service.js';
import { createGatewaySettingsRoutes } from './routes.js';
import type { GatewaySettingsService } from './service.js';

const PROJECT_PATH = '/v1/projects/project_1/gateway';

function emptyEnforcementDocument(): RulesDocument {
  return {
    enforcement: { settings: {}, rules: [] },
    diagnosis: { rules: [] },
  };
}

function rulesServiceStub(document?: Partial<RulesDocument>): {
  service: RulesService;
  getDocument: ReturnType<typeof vi.fn>;
  replaceEnforcementProfile: ReturnType<typeof vi.fn>;
} {
  const getDocument = vi.fn(async () => ({
    ...emptyEnforcementDocument(),
    ...document,
    enforcement: {
      ...emptyEnforcementDocument().enforcement,
      ...document?.enforcement,
    },
  }));
  const replaceEnforcementProfile = vi.fn(async () => getDocument());
  return {
    getDocument,
    replaceEnforcementProfile,
    service: { getDocument, replaceEnforcementProfile } as unknown as RulesService,
  };
}

function userContext(): RequestContext {
  return {
    organizationId: 'org_1',
    projectId: 'project_1',
    actor: {
      type: 'user',
      userId: 'user_1',
      workspace: {
        canCreateOrganizations: false,
        organizations: [
          {
            id: 'org_1',
            role: 'OWNER',
            projects: [{ id: 'project_1', role: 'OWNER' }],
          },
        ],
      },
    },
  };
}

function apiKeyContext(capabilities: readonly string[]): RequestContext {
  return {
    organizationId: 'org_1',
    projectId: 'project_1',
    actor: {
      type: 'api_key',
      apiKeyId: 'key_1',
      apiKeyCapabilities: capabilities,
      apiKeyScope: { type: 'project', orgId: 'org_1', projectId: 'project_1' },
      accessState: 'active',
    },
  };
}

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

function createApp(
  overrides: Partial<GatewaySettingsService> = {},
  context: RequestContext = userContext(),
  rules: ReturnType<typeof rulesServiceStub> = rulesServiceStub(),
): {
  app: Hono;
  updateForUser: ReturnType<typeof vi.fn>;
  rulesService: ReturnType<typeof rulesServiceStub>;
} {
  const updateForUser = vi.fn(async () => record());
  const service = {
    getForUser: async () => record(),
    updateForUser,
    getSettingsForProject: async () => record(),
    ...overrides,
  } as unknown as GatewaySettingsService;
  const app = new Hono();
  app.route(
    '/',
    createGatewaySettingsRoutes(
      {
        sessionUserResolver: { resolve: async () => ({ id: 'user_1' }) as SessionUser },
        gateway: service,
        rulesService: rules.service,
      },
      { resolve: async () => context } as AuthResolver,
    ),
  );
  return { app, updateForUser, rulesService: rules };
}

describe('gateway settings model policies', () => {
  it('previews an unsaved denylist without persisting the profile or executing a tool', async () => {
    const { app, rulesService } = createApp();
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
    expect(rulesService.replaceEnforcementProfile).not.toHaveBeenCalled();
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
    const { app, rulesService } = createApp();
    const response = await app.request(`${PROJECT_PATH}/guardrails`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'enforce',
        rules: [{ rule: 'misspelled', enabled: true, action: 'block' }],
      }),
    });
    expect(response.status).toBe(400);
    expect(rulesService.replaceEnforcementProfile).not.toHaveBeenCalled();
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
  it('returns the unified enforcement family as a profile', async () => {
    const rules = rulesServiceStub({
      enforcement: {
        settings: { parallelChecks: true },
        rules: [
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
    });
    const { app } = createApp({}, userContext(), rules);

    const response = await app.request(`${PROJECT_PATH}/guardrails`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      schema: 'provon.guardrails/v1',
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
    expect(rules.getDocument).toHaveBeenCalledWith('project_1');
  });

  it('replaces the whole profile through RulesService', async () => {
    const rules = rulesServiceStub();
    const { app } = createApp({}, userContext(), rules);

    const response = await app.request(`${PROJECT_PATH}/guardrails`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        schema: 'provon.guardrails/v1',
        // Legacy project-wide mode is ignored.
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
    expect(rules.replaceEnforcementProfile).toHaveBeenCalledWith('project_1', {
      settings: {},
      rules: [
        {
          id: 'provon.guard.pii',
          enabled: true,
          config: { action: 'transform', categories: ['email'] },
        },
      ],
    });
  });

  it('persists the guardrail supporting-evidence policy in family settings', async () => {
    const rules = rulesServiceStub();
    const { app } = createApp({}, userContext(), rules);

    const response = await app.request(`${PROJECT_PATH}/guardrails`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        schema: 'provon.guardrails/v1',
        evidenceCapture: {
          includeFailed: false,
          includeModelReviews: false,
        },
        rules: [],
      }),
    });

    expect(response.status).toBe(200);
    const profile = rules.replaceEnforcementProfile.mock.calls[0]![1] as {
      settings: Record<string, unknown>;
    };
    expect(profile.settings).toEqual({
      evidenceCapture: {
        includeFailed: false,
        includeModelReviews: false,
      },
    });
  });

  it('returns evidenceCapture in the guardrail profile read', async () => {
    const rules = rulesServiceStub({
      enforcement: {
        settings: {
          evidenceCapture: {
            includeFailed: true,
            includeModelReviews: false,
          },
        },
        rules: [],
      },
    });
    const { app } = createApp({}, userContext(), rules);

    const response = await app.request(`${PROJECT_PATH}/guardrails`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      evidenceCapture: {
        includeFailed: true,
        includeModelReviews: false,
      },
    });
  });

  it('rejects a profile without rules and reports the failing path', async () => {
    const rules = rulesServiceStub();
    const { app } = createApp({}, userContext(), rules);

    const response = await app.request(`${PROJECT_PATH}/guardrails`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'audit' }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: {
        code: 'INVALID_GUARDRAIL_PROFILE',
        details: { path: 'rules' },
      },
    });
    expect(rules.replaceEnforcementProfile).not.toHaveBeenCalled();
  });

  it('reports the failing rule path for invalid parameters', async () => {
    const rules = rulesServiceStub();
    const { app } = createApp({}, userContext(), rules);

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
    expect(rules.replaceEnforcementProfile).not.toHaveBeenCalled();
  });

  it('lets an API key with rules:read read the profile', async () => {
    const rules = rulesServiceStub({
      enforcement: {
        settings: { parallelChecks: true },
        rules: [
          {
            id: 'provon.guard.pii',
            enabled: true,
            config: { action: 'block', categories: ['email'] },
          },
        ],
      },
    });
    const { app } = createApp({}, apiKeyContext(['rules:read']), rules);

    const response = await app.request(`${PROJECT_PATH}/guardrails`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      schema: 'provon.guardrails/v1',
      parallelChecks: true,
      rules: [{ rule: 'pii', enabled: true, action: 'block' }],
    });
  });

  it('lets an API key with guardrails:evaluate read the profile', async () => {
    const rules = rulesServiceStub({
      enforcement: {
        settings: { parallelChecks: true },
        rules: [
          {
            id: 'provon.guard.pii',
            enabled: true,
            config: { action: 'block', categories: ['email'] },
          },
        ],
      },
    });
    const { app } = createApp({}, apiKeyContext(['guardrails:evaluate']), rules);

    const response = await app.request(`${PROJECT_PATH}/guardrails`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ parallelChecks: true });
  });

  it('rejects an API key without rules:read or guardrails:evaluate on profile reads', async () => {
    const { app } = createApp({}, apiKeyContext(['telemetry:read']));

    const response = await app.request(`${PROJECT_PATH}/guardrails`);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: {
        code: 'FORBIDDEN',
        message: 'API key missing capability: rules:read or guardrails:evaluate',
      },
    });
  });

  it('lets an API key with rules:write replace the profile', async () => {
    const rules = rulesServiceStub();
    const { app } = createApp({}, apiKeyContext(['rules:write']), rules);

    const response = await app.request(`${PROJECT_PATH}/guardrails`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'audit', rules: [] }),
    });

    expect(response.status).toBe(200);
    expect(rules.replaceEnforcementProfile).toHaveBeenCalledWith(
      'project_1',
      expect.objectContaining({ settings: {} }),
    );
  });

  it('rejects an API key with only rules:read on profile writes', async () => {
    const rules = rulesServiceStub();
    const { app } = createApp({}, apiKeyContext(['rules:read']), rules);

    const response = await app.request(`${PROJECT_PATH}/guardrails`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'audit', rules: [] }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { message: 'API key missing capability: rules:write' },
    });
    expect(rules.replaceEnforcementProfile).not.toHaveBeenCalled();
  });

  it('rejects an API key with only guardrails:evaluate on profile writes', async () => {
    const rules = rulesServiceStub();
    const { app } = createApp({}, apiKeyContext(['guardrails:evaluate']), rules);

    const response = await app.request(`${PROJECT_PATH}/guardrails`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'audit', rules: [] }),
    });

    expect(response.status).toBe(403);
    expect(rules.replaceEnforcementProfile).not.toHaveBeenCalled();
  });
});
