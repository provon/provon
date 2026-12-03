import { describe, expect, it } from 'vitest';
import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import type { GatewayToolCheckConfig } from '@provon/meta-store/gateway/tool-check-settings';
import {
  createAgentHookGuardrailEvaluationRoutes,
  type GuardrailEvaluationRequest,
} from './guardrail-evaluation-routes.js';

const projectId = 'project_1';
const routePath = '/v1/guardrails/evaluate';

function authResolver(capabilities: readonly string[]): AuthResolver {
  return {
    async resolve(): Promise<RequestContext> {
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
    },
  };
}

function settings(config: GatewayToolCheckConfig) {
  return { get: async () => config };
}

function request(body: unknown, headers: Record<string, string> = {}) {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}

function toolCall(
  toolName = 'Bash',
  args: unknown = { command: 'ls' },
): GuardrailEvaluationRequest {
  return {
    stage: 'pre_tool_use',
    endpoint: 'chat-completions',
    body: {
      messages: [
        {
          role: 'assistant',
          tool_calls: [
            {
              type: 'function',
              function: { name: toolName, arguments: JSON.stringify(args) },
            },
          ],
        },
      ],
    },
    source: 'claude',
    sessionId: 'session_1',
    cwd: '/repo',
  };
}

describe('agent hook guardrail evaluation route', () => {
  it('requires guardrails:evaluate on API keys', async () => {
    const app = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['telemetry:ingest']),
      settings: settings({ config: { mode: 'enforce' }, rules: [] }),
    });
    const response = await app.request(routePath, request(toolCall()));
    expect(response.status).toBe(403);
  });

  it('allows when no policy is configured', async () => {
    const app = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: settings({ config: { mode: 'off' }, rules: [] }),
    });
    const response = await app.request(routePath, request(toolCall()));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      decision: 'allow',
      mode: 'off',
      matched: false,
      wouldBlock: false,
    });
  });

  it('denies a matching tool-call rule in enforce mode', async () => {
    const app = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: settings({
        config: { mode: 'enforce' },
        rules: [
          {
            id: 'provon.guard.tool-call-denylist',
            enabled: true,
            config: { action: 'block', rules: [{ tool: 'Bash' }] },
          },
        ],
      }),
    });
    const response = await app.request(
      routePath,
      request(toolCall('Bash', { command: 'rm -rf /' })),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      decision: 'deny',
      mode: 'enforce',
      matched: true,
      rule: { pluginId: 'provon.guard.tool-call-denylist', action: 'block' },
      reason: 'Tool call blocked by Provon guardrail tool-call-denylist.',
    });
  });

  it('reports audit matches without denying', async () => {
    const app = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: settings({
        config: { mode: 'audit' },
        rules: [
          {
            id: 'provon.guard.tool-call-denylist',
            enabled: true,
            config: { action: 'block', rules: [{ tool: 'Bash' }] },
          },
        ],
      }),
    });
    const response = await app.request(
      routePath,
      request(toolCall('Bash', { command: 'rm -rf /' })),
    );
    await expect(response.json()).resolves.toMatchObject({
      decision: 'allow',
      mode: 'audit',
      matched: true,
      wouldBlock: true,
      rule: { pluginId: 'provon.guard.tool-call-denylist', action: 'audit' },
    });
  });

  it('surfaces the configured deny reason in the top-level reason', async () => {
    const app = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: settings({
        config: { mode: 'enforce' },
        rules: [
          {
            id: 'provon.guard.tool-call-denylist',
            enabled: true,
            config: {
              action: 'block',
              rules: [{ tool: 'Bash', reason: 'Production shells require approval.' }],
            },
          },
        ],
      }),
    });
    const response = await app.request(routePath, request(toolCall('Bash', { command: 'ls' })));
    await expect(response.json()).resolves.toMatchObject({
      decision: 'deny',
      rule: {
        pluginId: 'provon.guard.tool-call-denylist',
        reason: 'Production shells require approval.',
      },
      reason:
        'Tool call blocked by Provon guardrail tool-call-denylist (Production shells require approval.).',
    });
  });

  it('surfaces the semantic checker reason instead of a generic message', async () => {
    const app = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: settings({
        config: { mode: 'enforce' },
        rules: [
          {
            id: 'provon.guard.semantic',
            enabled: true,
            config: {
              action: 'block',
              policies: [
                {
                  id: 'prod-data',
                  action: 'block',
                  model: 'checker',
                  policy: 'Block production data deletion.',
                  directions: ['output'],
                  categories: ['prod_data'],
                },
              ],
            },
          },
        ],
      }),
    });
    const response = await app.request(routePath, request(toolCall('Bash', { command: 'ls' })));
    await expect(response.json()).resolves.toMatchObject({
      decision: 'deny',
      rule: { pluginId: 'provon.guard.semantic', reason: 'semantic_checker_unavailable' },
      reason: 'Tool call blocked by Provon guardrail semantic (semantic_checker_unavailable).',
    });
  });

  it('accepts conversations up to the Gateway JSON body limit', async () => {
    const app = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: settings({ config: { mode: 'off' }, rules: [] }),
    });
    const atLimit = await app.request(
      routePath,
      request(toolCall('Bash', { command: 'x'.repeat(1024 * 1024) })),
    );
    expect(atLimit.status).toBe(200);
    const overLimit = await app.request(
      routePath,
      request(toolCall('Bash', { command: 'x'.repeat(4 * 1024 * 1024) })),
    );
    expect(overLimit.status).toBe(413);
  });

  it('returns a bounded error instead of leaking an evaluation failure', async () => {
    const app = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: {
        get: async () => {
          throw new Error('database unavailable');
        },
      },
    });
    const response = await app.request(routePath, request(toolCall()));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({
      decision: 'allow',
      error: 'evaluation_failed',
    });
    expect(text).not.toContain('database unavailable');
  });

  it('rejects a request without a stage', async () => {
    const app = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: settings({ config: { mode: 'enforce' }, rules: [] }),
    });
    const response = await app.request(
      routePath,
      request({ endpoint: 'chat-completions', body: { messages: [] } }),
    );
    expect(response.status).toBe(400);
  });

  it('rejects an unsupported stage', async () => {
    const app = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: settings({ config: { mode: 'enforce' }, rules: [] }),
    });
    const response = await app.request(
      routePath,
      request({
        stage: 'user_prompt_submit',
        endpoint: 'chat-completions',
        body: { messages: [] },
      }),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INVALID_REQUEST' },
    });
  });

  it('rejects an unsupported endpoint', async () => {
    const app = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: settings({ config: { mode: 'enforce' }, rules: [] }),
    });
    const response = await app.request(
      routePath,
      request({ stage: 'pre_tool_use', endpoint: 'grpc', body: { messages: [] } }),
    );
    expect(response.status).toBe(400);
  });

  it('rejects a body without a tool call', async () => {
    const app = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: settings({ config: { mode: 'enforce' }, rules: [] }),
    });
    const response = await app.request(
      routePath,
      request({
        stage: 'pre_tool_use',
        endpoint: 'chat-completions',
        body: { messages: [{ role: 'user', content: 'hello' }] },
      }),
    );
    expect(response.status).toBe(400);
  });
});
