import { describe, expect, it, vi } from 'vitest';
import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import type { DiagnosticRuleEnqueuer } from '../diagnostics/diagnostic-rule-service.js';
import type { GatewayToolCheckPolicy } from '../mcp/tool-check-settings.js';
import { createEvalRoutes } from './eval-routes.js';

const projectId = 'project_1';
const projectRoutePath = `/v1/projects/${projectId}/eval`;
const keyDerivedRoutePath = '/v1/eval';

function apiKeyContext(capabilities: readonly string[]): RequestContext {
  return {
    organizationId: 'org_1',
    projectId,
    actor: {
      type: 'api_key',
      apiKeyId: 'key_1',
      apiKeyCapabilities: capabilities,
      apiKeyScope: { type: 'project', orgId: 'org_1', projectId },
      accessState: 'active',
    },
  };
}

function userContext(): RequestContext {
  return {
    organizationId: 'org_1',
    projectId,
    actor: {
      type: 'user',
      userId: 'user_1',
      workspace: {
        canCreateOrganizations: true,
        organizations: [
          {
            id: 'org_1',
            role: 'owner',
            projects: [{ id: projectId, role: 'owner' }],
          },
        ],
      },
    },
  };
}

function authResolver(
  capabilities: readonly string[],
  resolve?: AuthResolver['resolve'],
): AuthResolver {
  return {
    async resolve(request, requestedProjectId, runBackgroundTask) {
      if (resolve) return resolve(request, requestedProjectId, runBackgroundTask);
      return apiKeyContext(capabilities);
    },
  };
}

function request(path: string, body: unknown) {
  return new Request(`https://example.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function toolCallBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    stage: 'tool_call_pre',
    source: 'claude',
    sessionId: 'session_1',
    conversation: {
      transcript: [{ kind: 'user', source: 'root_user', text: 'List files.' }],
    },
    toolCall: {
      callId: 'call_1',
      kind: 'shell',
      name: 'Bash',
      arguments: { command: 'ls' },
    },
    workspace: { cwd: '/repo' },
    ...overrides,
  };
}

function conversationBody(): Record<string, unknown> {
  return {
    stage: 'conversation_settled',
    conversationId: 'conversation_1',
    traceIds: ['trace_1'],
  };
}

function toolRoute(capabilities: readonly string[] = ['evaluations:invoke']) {
  const policy: GatewayToolCheckPolicy = { config: {}, posture: 'off', rules: [] };
  return createEvalRoutes({
    authResolver: authResolver(capabilities),
    toolCallPre: {
      settings: { get: async () => policy },
      newReviewId: () => 'rev_test',
      now: () => 1_000,
    },
  });
}

describe('unified eval route', () => {
  it('returns the camelCase synchronous tool-call decision', async () => {
    const response = await toolRoute().request(
      projectRoutePath,
      request(projectRoutePath, toolCallBody()),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      evaluationId: 'rev_test',
      stage: 'tool_call_pre',
      status: 'completed',
      decision: 'allow',
      mode: 'off',
      callId: 'call_1',
      actionHash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      matched: false,
      wouldBlock: false,
      wouldAsk: false,
      decisionSource: 'none',
    });
  });

  it('requires evaluations:invoke for API keys on tool_call_pre', async () => {
    const response = await toolRoute(['diagnostics:write']).request(
      projectRoutePath,
      request(projectRoutePath, toolCallBody()),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'FORBIDDEN' },
    });
  });

  it('accepts conversation_settled and returns 202 with the run identity', async () => {
    const enqueueSettledRun = vi.fn(async () => ({
      conversationId: 'conversation_1',
      runId: 'run_1',
      revision: 'revision_1',
      enabledRules: 2,
      runsCreated: 1,
    }));
    const route = createEvalRoutes({
      authResolver: authResolver(['evaluations:invoke']),
      conversationSettled: {
        ruleService: { enqueueSettledRun } as unknown as DiagnosticRuleEnqueuer,
      },
    });

    const response = await route.request(
      projectRoutePath,
      request(projectRoutePath, conversationBody()),
    );

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({
      evaluationId: 'run_1',
      stage: 'conversation_settled',
      status: 'accepted',
      conversationId: 'conversation_1',
      runId: 'run_1',
      revision: 'revision_1',
      enabledRules: 2,
      runsCreated: 1,
      deduplicated: false,
    });
    expect(enqueueSettledRun).toHaveBeenCalledWith(projectId, {
      conversationId: 'conversation_1',
      traceIds: ['trace_1'],
    });
  });

  it('marks an existing settled run as deduplicated', async () => {
    const ruleService = {
      enqueueSettledRun: vi.fn(async () => ({
        conversationId: 'conversation_1',
        runId: 'run_1',
        revision: 'revision_1',
        enabledRules: 1,
        runsCreated: 0,
      })),
    } as unknown as DiagnosticRuleEnqueuer;
    const route = createEvalRoutes({
      authResolver: authResolver(['evaluations:invoke']),
      conversationSettled: { ruleService },
    });

    const response = await route.request(
      projectRoutePath,
      request(projectRoutePath, conversationBody()),
    );

    await expect(response.json()).resolves.toMatchObject({
      runId: 'run_1',
      deduplicated: true,
    });
  });

  it('rejects selector fields before stage dispatch', async () => {
    const response = await toolRoute().request(
      projectRoutePath,
      request(projectRoutePath, { ...conversationBody(), targets: ['diagnosis'] }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INVALID_EVAL_REQUEST', details: { field: 'targets' } },
    });
  });

  it('reports a stage without deployment wiring as unavailable', async () => {
    const route = createEvalRoutes({ authResolver: authResolver(['evaluations:invoke']) });

    const response = await route.request(
      projectRoutePath,
      request(projectRoutePath, toolCallBody()),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'EVAL_STAGE_UNAVAILABLE' },
    });
  });

  it('requires evaluations:invoke for API keys on conversation_settled', async () => {
    const route = createEvalRoutes({
      authResolver: authResolver(['diagnostics:write']),
      conversationSettled: { ruleService: {} as DiagnosticRuleEnqueuer },
    });

    const response = await route.request(
      projectRoutePath,
      request(projectRoutePath, conversationBody()),
    );

    expect(response.status).toBe(403);
  });

  it('resolves the key-derived route without a requested project', async () => {
    const resolve = vi.fn(async () => apiKeyContext(['evaluations:invoke']));
    const route = createEvalRoutes({
      authResolver: { resolve },
      toolCallPre: {
        settings: { get: async () => ({ config: {}, posture: 'off', rules: [] }) },
        newReviewId: () => 'rev_test',
        now: () => 1_000,
      },
    });

    const response = await route.request(
      keyDerivedRoutePath,
      request(keyDerivedRoutePath, toolCallBody()),
    );

    expect(response.status).toBe(200);
    expect(resolve).toHaveBeenCalledWith(expect.any(Request), undefined, undefined);
  });

  it('derives the settled project from the API key on the key-derived route', async () => {
    const enqueueSettledRun = vi.fn(async () => ({
      conversationId: 'conversation_1',
      runId: 'run_1',
      revision: 'revision_1',
      enabledRules: 1,
      runsCreated: 1,
    }));
    const route = createEvalRoutes({
      authResolver: authResolver(['evaluations:invoke']),
      conversationSettled: {
        ruleService: { enqueueSettledRun } as unknown as DiagnosticRuleEnqueuer,
      },
    });

    const response = await route.request(
      keyDerivedRoutePath,
      request(keyDerivedRoutePath, conversationBody()),
    );

    expect(response.status).toBe(202);
    expect(enqueueSettledRun).toHaveBeenCalledWith(projectId, {
      conversationId: 'conversation_1',
      traceIds: ['trace_1'],
    });
  });

  it('rejects session users on the key-derived route instead of choosing a first project', async () => {
    const enqueueSettledRun = vi.fn();
    const route = createEvalRoutes({
      authResolver: authResolver([], async () => userContext()),
      conversationSettled: {
        ruleService: { enqueueSettledRun } as unknown as DiagnosticRuleEnqueuer,
      },
    });

    const response = await route.request(
      keyDerivedRoutePath,
      request(keyDerivedRoutePath, conversationBody()),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'UNAUTHORIZED' },
    });
    expect(enqueueSettledRun).not.toHaveBeenCalled();
  });
});
