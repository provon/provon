import { describe, expect, it, vi } from 'vitest';
import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import type {
  GatewayModelClient,
  GatewayModelDecisionInput,
} from '../host-adapters/gateway-model-client.js';
import type { GatewayToolCheckPolicy } from '../mcp/tool-check-settings.js';
import { createGuardRoutes } from './guard-routes.js';

const projectId = 'project_1';
const projectRoutePath = `/v1/projects/${projectId}/guard`;
const keyDerivedRoutePath = '/v1/guard';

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
    source: 'claude',
    conversationId: 'conversation_1',
    delta: [{ id: 'msg_1', kind: 'user', source: 'root_user', text: 'List files.' }],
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

function toolRoute(capabilities: readonly string[] = ['guard:invoke']) {
  const policy: GatewayToolCheckPolicy = { config: {}, posture: 'off', rules: [] };
  return createGuardRoutes({
    authResolver: authResolver(capabilities),
    toolCallPre: {
      settings: { get: async () => policy },
      newReviewId: () => 'rev_test',
      now: () => 1_000,
    },
  });
}

describe('guard route', () => {
  it('returns the camelCase synchronous tool-call decision', async () => {
    const response = await toolRoute().request(
      projectRoutePath,
      request(projectRoutePath, toolCallBody()),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      evaluationId: 'rev_test',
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
    expect(body).not.toHaveProperty('stage');
  });

  it('keeps an audit verdict when a model rule hits the review deadline', async () => {
    const policy: GatewayToolCheckPolicy = {
      config: {},
      posture: 'enforce',
      rules: [
        {
          id: 'provon.guard.action-authorization',
          enabled: true,
          config: { action: 'audit' },
        },
      ],
    };
    const decide = vi.fn((input: GatewayModelDecisionInput) => {
      return new Promise<never>((_, reject) => {
        input.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
    });
    const modelClient: GatewayModelClient = {
      chat: vi.fn(),
      decide,
    };
    const routes = createGuardRoutes({
      authResolver: authResolver(['guard:invoke']),
      toolCallPre: {
        settings: { get: async () => policy },
        modelClient,
        newReviewId: () => 'rev_timeout',
        now: () => Date.now(),
      },
    });

    const response = await routes.request(
      projectRoutePath,
      request(projectRoutePath, toolCallBody()),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: 'completed',
      decision: 'allow',
      matched: true,
      wouldAsk: true,
      decisionSource: 'rule',
    });
  }, 15_000);

  it('requires guard:invoke for API keys', async () => {
    const response = await toolRoute(['rules:write']).request(
      projectRoutePath,
      request(projectRoutePath, toolCallBody()),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'FORBIDDEN' },
    });
  });

  it('rejects the removed stage field', async () => {
    const response = await toolRoute().request(
      projectRoutePath,
      request(projectRoutePath, toolCallBody({ stage: 'tool_call_pre' })),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INVALID_GUARD_REQUEST', details: { field: 'stage' } },
    });
  });

  it('rejects selector fields before parsing the envelope', async () => {
    const response = await toolRoute().request(
      projectRoutePath,
      request(projectRoutePath, toolCallBody({ targets: ['check'] })),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INVALID_GUARD_REQUEST', details: { field: 'targets' } },
    });
  });

  it('reports the route as unavailable when no decision engine is wired', async () => {
    const route = createGuardRoutes({ authResolver: authResolver(['guard:invoke']) });

    const response = await route.request(
      projectRoutePath,
      request(projectRoutePath, toolCallBody()),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'GUARD_UNAVAILABLE' },
    });
  });

  it('resolves the key-derived route without a requested project through organization key resolution', async () => {
    const keyContext = apiKeyContext(['guard:invoke']);
    const resolveOrganization = vi.fn(async () => ({
      organizationId: 'org_1',
      actor: keyContext.actor,
    }));
    const route = createGuardRoutes({
      authResolver: { resolve: vi.fn(), resolveOrganization },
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
    expect(resolveOrganization).toHaveBeenCalledWith(expect.any(Request));
    expect(resolveOrganization).toHaveBeenCalledOnce();
  });

  it('evaluates an organization-scoped key without a project target', async () => {
    const keyContext = apiKeyContext(['guard:invoke']);
    const orgActor = {
      ...keyContext.actor,
      apiKeyScope: { type: 'organization' as const, orgId: 'org_1' },
    };
    const route = createGuardRoutes({
      authResolver: {
        resolve: vi.fn(),
        resolveOrganization: vi.fn(async () => ({
          organizationId: 'org_1',
          actor: orgActor,
        })),
      },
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
  });

  it('rejects session users on the key-derived route instead of choosing a first project', async () => {
    const route = createGuardRoutes({
      authResolver: authResolver([], async () => userContext()),
    });

    const response = await route.request(
      keyDerivedRoutePath,
      request(keyDerivedRoutePath, toolCallBody()),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'UNAUTHORIZED' },
    });
  });

  it('records a decision span for SDK callers that opt in', async () => {
    const writeModelReviewTrace = vi.fn(async () => {});
    const route = createGuardRoutes({
      authResolver: authResolver(['guard:invoke']),
      toolCallPre: {
        settings: { get: async () => ({ config: {}, posture: 'off', rules: [] }) },
        newReviewId: () => 'rev_test',
        now: () => 1_000,
        writeModelReviewTrace,
      },
    });
    const traceId = 'a'.repeat(32);
    const parentSpanId = 'b'.repeat(16);
    const response = await route.request(
      projectRoutePath,
      new Request(`https://example.test${projectRoutePath}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-provon-record-decision': '1',
          'x-otel-trace-id': traceId,
          'x-otel-parent-span-id': parentSpanId,
        },
        body: JSON.stringify(toolCallBody()),
      }),
    );

    expect(response.status).toBe(200);
    expect(writeModelReviewTrace).toHaveBeenCalledOnce();
    const written = writeModelReviewTrace.mock.calls[0]![0];
    expect(written.traceId).toBe(traceId);
    expect(written.spans).toHaveLength(1);
    expect(written.spans[0]).toMatchObject({
      name: 'provon.guard.tool_call',
      trace_id: traceId,
      parent_span_id: parentSpanId,
      status: 'OK',
      attributes: {
        'provon.guard.decision': 'allow',
        'provon.source': 'claude',
        'gen_ai.conversation.id': 'conversation_1',
      },
      resource_attributes: { 'service.name': 'provon-sdk', 'provon.project_id': projectId },
    });
  });

  it('does not record an allow decision span without the SDK opt-in header', async () => {
    const writeModelReviewTrace = vi.fn(async () => {});
    const route = createGuardRoutes({
      authResolver: authResolver(['guard:invoke']),
      toolCallPre: {
        settings: { get: async () => ({ config: {}, posture: 'off', rules: [] }) },
        newReviewId: () => 'rev_test',
        now: () => 1_000,
        writeModelReviewTrace,
      },
    });
    const response = await route.request(
      projectRoutePath,
      request(projectRoutePath, toolCallBody()),
    );

    expect(response.status).toBe(200);
    expect(writeModelReviewTrace).not.toHaveBeenCalled();
  });

  it('derives a conversation trace id when an SDK caller does not send trace headers', async () => {
    const writeModelReviewTrace = vi.fn(async () => {});
    const route = createGuardRoutes({
      authResolver: authResolver(['guard:invoke']),
      toolCallPre: {
        settings: { get: async () => ({ config: {}, posture: 'off', rules: [] }) },
        newReviewId: () => 'rev_test',
        now: () => 1_000,
        writeModelReviewTrace,
      },
    });
    const response = await route.request(
      projectRoutePath,
      new Request(`https://example.test${projectRoutePath}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-provon-record-decision': '1',
        },
        body: JSON.stringify(toolCallBody()),
      }),
    );

    expect(response.status).toBe(200);
    const written = writeModelReviewTrace.mock.calls[0]![0];
    expect(written.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(written.traceId).not.toBe('0'.repeat(32));
    expect(written.spans[0]).toMatchObject({
      trace_id: written.traceId,
      parent_span_id: null,
    });
  });
});
