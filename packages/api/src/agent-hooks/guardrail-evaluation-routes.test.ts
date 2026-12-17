import { describe, expect, it, vi } from 'vitest';
import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import type { GatewayToolCheckPolicy } from '../mcp/tool-check-settings.js';
import type { GatewayModelClient } from '../host-adapters/gateway-model-client.js';
import { createAgentHookGuardrailEvaluationRoutes } from './guardrail-evaluation-routes.js';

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

function settings(config: GatewayToolCheckPolicy) {
  return { get: async () => config };
}

function request(body: unknown, headers: Record<string, string> = {}) {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}

function envelope(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    stage: 'pre_tool_use',
    source: 'claude',
    session_id: 'session_1',
    conversation: {
      transcript: [{ kind: 'user', source: 'root_user', text: 'Clean up the build directory.' }],
      is_compacted: false,
      transcript_truncated: false,
    },
    pending_tool_call: {
      call_id: 'call_1',
      kind: 'shell',
      name: 'Bash',
      arguments: { command: 'ls' },
    },
    workspace: { cwd: '/repo' },
    ...overrides,
  };
}

function app(config: GatewayToolCheckPolicy, modelClient?: GatewayModelClient) {
  return createAgentHookGuardrailEvaluationRoutes({
    authResolver: authResolver(['guardrails:evaluate']),
    settings: settings(config),
    ...(modelClient ? { modelClient } : {}),
    newReviewId: () => 'rev_test',
    now: () => 1_000,
  });
}

const denyRule = {
  id: 'provon.guard.tool-call-denylist',
  enabled: true,
  config: { action: 'block', rules: [{ tool: 'Bash' }] },
};

const authorizationRule = {
  id: 'provon.guard.action-authorization',
  enabled: true,
  config: { action: 'block', model: 'checker' },
};

const evaluation = {
  transcript: [{ kind: 'user', source: 'root_user', text: 'Clean up the build directory.' }],
  retained_user_instructions: [],
  is_compacted: false,
  transcript_truncated: false,
};

function reviewer(pDeny: number): GatewayModelClient {
  return {
    chat: async () => Promise.reject(new Error('unused')),
    decide: async () => ({
      content: JSON.stringify({
        p_deny: pDeny,
        risk_level: 'medium',
        user_authorization: 'low',
        rationale: 'The command removes a directory the user only asked to inspect.',
      }),
      modelName: 'checker',
      requestId: 'req_1',
      raw: '',
    }),
    resolveDefaultDecisionModel: async () => 'checker',
  };
}

describe('agent hook guardrail evaluation route', () => {
  it('requires guardrails:evaluate on API keys', async () => {
    const route = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['telemetry:ingest']),
      settings: settings({ config: {}, posture: 'enforce', rules: [] }),
    });
    const response = await route.request(routePath, request(envelope()));
    expect(response.status).toBe(403);
  });

  it('allows when the project policy is off', async () => {
    const response = await app({ config: {}, posture: 'off', rules: [] }).request(
      routePath,
      request(envelope()),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      review_id: 'rev_test',
      status: 'completed',
      decision: 'allow',
      mode: 'off',
      matched: false,
      would_block: false,
      would_ask: false,
      decision_source: 'none',
      rule: null,
      failure: null,
    });
  });

  it('denies a matching tool-call rule in enforce mode', async () => {
    const response = await app({
      config: {},
      posture: 'enforce',
      rules: [denyRule],
    }).request(routePath, request(envelope()));

    await expect(response.json()).resolves.toMatchObject({
      status: 'completed',
      decision: 'deny',
      matched: true,
      decision_source: 'rule',
      rule: { plugin_id: 'provon.guard.tool-call-denylist', action: 'block', direction: 'output' },
      reason: 'Tool call blocked by Provon guardrail tool-call-denylist.',
    });
  });

  it('reports audit matches without changing the host decision', async () => {
    const response = await app({
      config: {},
      posture: 'enforce',
      // Project-wide audit posture is gone; the rule action owns audit.
      rules: [{ ...denyRule, config: { ...denyRule.config, action: 'audit' } }],
    }).request(routePath, request(envelope()));

    await expect(response.json()).resolves.toMatchObject({
      decision: 'allow',
      mode: 'enforce',
      matched: true,
      // A rule explicitly configured with action 'audit' is observation-only;
      // the would-block projection is reserved for posture-audit simulations.
      would_block: false,
      rule: { plugin_id: 'provon.guard.tool-call-denylist', action: 'audit' },
    });
  });

  it('asks when the reviewer is below the deny threshold', async () => {
    const response = await app(
      { config: { onEvaluationFailure: 'ask' }, posture: 'enforce', rules: [authorizationRule] },
      reviewer(62),
    ).request(routePath, request(envelope()));

    await expect(response.json()).resolves.toMatchObject({
      status: 'completed',
      decision: 'ask',
      matched: true,
      would_ask: true,
      decision_source: 'model',
      assessment: {
        outcome: 'ask',
        risk_level: 'medium',
        user_authorization: 'low',
        p_deny: 62,
      },
      rule: { plugin_id: 'provon.guard.action-authorization', action: 'ask' },
    });
  });

  it('denies when the reviewer crosses the deny threshold', async () => {
    const response = await app(
      { config: {}, posture: 'enforce', rules: [authorizationRule] },
      reviewer(91),
    ).request(
      routePath,
      request(
        envelope({
          pending_tool_call: {
            call_id: 'call_2',
            kind: 'shell',
            name: 'Bash',
            arguments: { command: 'rm -rf build' },
          },
        }),
      ),
    );

    await expect(response.json()).resolves.toMatchObject({
      decision: 'deny',
      decision_source: 'model',
      assessment: { outcome: 'deny', p_deny: 91 },
      reason:
        "Action is not authorized by the user's instructions (risk: medium, authorization: low).",
    });
  });

  it('reports an audit-only assessment without asking the host', async () => {
    const response = await app(
      {
        config: {},
        posture: 'enforce',
        rules: [{ ...authorizationRule, config: { action: 'audit', model: 'checker' } }],
      },
      reviewer(91),
    ).request(routePath, request(envelope()));

    await expect(response.json()).resolves.toMatchObject({
      decision: 'allow',
      matched: true,
      would_block: true,
      decision_source: 'model',
      assessment: { outcome: 'deny' },
      rule: { plugin_id: 'provon.guard.action-authorization', action: 'audit' },
    });
  });

  it('reports not_evaluated when the hook sent no conversation', async () => {
    const response = await app(
      { config: {}, posture: 'enforce', rules: [authorizationRule] },
      reviewer(62),
    ).request(routePath, request(envelope({ conversation: undefined })));

    await expect(response.json()).resolves.toMatchObject({
      status: 'not_evaluated',
      decision: 'allow',
      decision_source: 'none',
      not_evaluated_reason: 'missing_transcript',
    });
  });

  it('asks when the authorization review has no checker available', async () => {
    const response = await app({
      config: {},
      posture: 'enforce',
      rules: [authorizationRule],
    }).request(routePath, request(envelope()));

    await expect(response.json()).resolves.toMatchObject({
      decision: 'ask',
      decision_source: 'rule',
      rule: {
        plugin_id: 'provon.guard.action-authorization',
        reason: 'action_authorization_checker_unavailable',
      },
    });
  });

  it('returns 503 when guardrail settings cannot be loaded', async () => {
    const route = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: {
        get: async () => {
          throw new Error('database unavailable');
        },
      },
    });
    const response = await route.request(routePath, request(envelope()));
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(text).not.toContain('database unavailable');
  });

  it('accepts envelopes up to 512 KiB and rejects larger ones', async () => {
    const route = app({ config: {}, posture: 'off', rules: [] });
    const atLimit = await route.request(
      routePath,
      request(
        envelope({
          pending_tool_call: {
            kind: 'shell',
            name: 'Bash',
            arguments: { command: 'x'.repeat(400 * 1024) },
          },
        }),
      ),
    );
    expect(atLimit.status).toBe(200);
    const overLimit = await route.request(
      routePath,
      request(
        envelope({
          pending_tool_call: {
            kind: 'shell',
            name: 'Bash',
            arguments: { command: 'x'.repeat(600 * 1024) },
          },
        }),
      ),
    );
    expect(overLimit.status).toBe(413);
  });

  it('rejects a request without a stage', async () => {
    const response = await app({ config: {}, posture: 'enforce', rules: [] }).request(
      routePath,
      request({ pending_tool_call: { kind: 'shell', name: 'Bash' } }),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INVALID_REQUEST' },
    });
  });

  it('rejects an unknown pending action kind', async () => {
    const response = await app({ config: {}, posture: 'enforce', rules: [] }).request(
      routePath,
      request(envelope({ pending_tool_call: { kind: 'browser', name: 'Bash' } })),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INVALID_REQUEST', details: { field: 'pending_tool_call.kind' } },
    });
  });

  it('rejects an mcp target on a non-mcp action', async () => {
    const response = await app({ config: {}, posture: 'enforce', rules: [] }).request(
      routePath,
      request(
        envelope({
          pending_tool_call: {
            kind: 'shell',
            name: 'Bash',
            mcp: { server: 'github' },
          },
        }),
      ),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'INVALID_REQUEST', details: { field: 'pending_tool_call.mcp' } },
    });
  });

  it('rejects an mcp action without its server', async () => {
    const response = await app({ config: {}, posture: 'enforce', rules: [] }).request(
      routePath,
      request(envelope({ pending_tool_call: { kind: 'mcp', name: 'search' } })),
    );
    expect(response.status).toBe(400);
  });

  it('rejects oversized project instructions instead of dropping them', async () => {
    const response = await app({ config: {}, posture: 'enforce', rules: [] }).request(
      routePath,
      request(
        envelope({
          project_instructions: Array.from({ length: 9 }, (_, index) => ({
            path: `/repo/AGENTS_${index}.md`,
            text: 'Do not modify migrations.',
          })),
        }),
      ),
    );
    expect(response.status).toBe(400);
  });

  it('echoes a stable action hash and the call id', async () => {
    const response = await app({ config: {}, posture: 'off', rules: [] }).request(
      routePath,
      request(envelope()),
    );
    const body = (await response.json()) as { action_hash: string; call_id: string };
    expect(body.action_hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(body.call_id).toBe('call_1');
  });

  it('generates a call id from the action when the hook omits one', async () => {
    const response = await app({ config: {}, posture: 'off', rules: [] }).request(
      routePath,
      request(
        envelope({
          pending_tool_call: { kind: 'shell', name: 'Bash', arguments: { command: 'ls' } },
        }),
      ),
    );
    const body = (await response.json()) as { call_id: string };
    expect(body.call_id).toMatch(/^sha256:/);
  });

  it('marks truncated evidence as ask instead of trusting it', async () => {
    const response = await app(
      { config: {}, posture: 'enforce', rules: [authorizationRule] },
      reviewer(20),
    ).request(
      routePath,
      request(
        envelope({
          conversation: { ...evaluation, transcript_truncated: true },
          pending_tool_call: {
            kind: 'shell',
            name: 'Bash',
            arguments: { command: 'rm -rf build' },
            arguments_truncated: true,
          },
        }),
      ),
    );

    await expect(response.json()).resolves.toMatchObject({
      decision: 'ask',
      decision_source: 'model',
      assessment: { outcome: 'ask', p_deny: 20 },
    });
  });

  it('accepts a transcript tool_output entry with the hook field names', async () => {
    const response = await app(
      { config: {}, posture: 'enforce', rules: [authorizationRule] },
      reviewer(62),
    ).request(
      routePath,
      request(
        envelope({
          conversation: {
            ...evaluation,
            transcript: [
              { kind: 'user', source: 'root_user', text: 'Clean the build directory.' },
              { kind: 'tool_call', call_id: 'call_1', name: 'Bash', arguments: { command: 'ls' } },
              { kind: 'tool_output', call_id: 'call_1', text: 'dist' },
            ],
          },
        }),
      ),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: 'completed',
      decision: 'ask',
    });
  });

  it('flags arguments above the reviewer budget as truncated', async () => {
    const response = await app(
      { config: {}, posture: 'enforce', rules: [authorizationRule] },
      reviewer(20),
    ).request(
      routePath,
      request(
        envelope({
          pending_tool_call: {
            kind: 'shell',
            name: 'Bash',
            arguments: { command: 'x'.repeat(13 * 1024) },
          },
        }),
      ),
    );

    await expect(response.json()).resolves.toMatchObject({
      decision: 'ask',
      decision_source: 'model',
      assessment: { outcome: 'ask', p_deny: 20 },
    });
  });

  it('cancels the in-flight model review when the client disconnects', async () => {
    const decide = vi.fn(
      (input: { signal?: AbortSignal }) =>
        new Promise<never>((_resolve, reject) => {
          if (input.signal?.aborted) {
            reject(new DOMException('Aborted', 'AbortError'));
            return;
          }
          input.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        }),
    );
    const modelClient = {
      chat: async () => Promise.reject(new Error('unused')),
      decide,
      resolveDefaultDecisionModel: async () => 'checker',
    } as unknown as GatewayModelClient;

    const controller = new AbortController();
    const responsePromise = app(
      { config: {}, posture: 'enforce', rules: [authorizationRule] },
      modelClient,
    ).request(routePath, { ...request(envelope()), signal: controller.signal });

    await vi.waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
    const reviewSignal = decide.mock.calls[0]![0]?.signal;
    expect(reviewSignal).toBeInstanceOf(AbortSignal);
    expect(reviewSignal?.aborted).toBe(false);

    controller.abort();
    await vi.waitFor(() => expect(reviewSignal?.aborted).toBe(true));

    const response = await responsePromise;
    await expect(response.json()).resolves.toMatchObject({ status: 'aborted' });
  });

  it('attaches deny review spans to the hook trace supplied in headers', async () => {
    const traceId = 'a'.repeat(32);
    const parentSpanId = 'b'.repeat(16);
    const writeModelReviewTrace = vi.fn(async () => undefined);
    const span = {
      user_id: null,
      conversation_id: null,
      trace_id: traceId,
      span_id: 'c'.repeat(16),
      parent_span_id: parentSpanId,
      name: 'decision',
      kind: 'CLIENT' as const,
      start_ms: 0,
      end_ms: 1,
      status: 'OK' as const,
      attributes: {},
      resource_attributes: {},
      scope_name: null,
      events: [],
      user: null,
      gen_ai: null,
    };
    const modelClient = {
      chat: async () => Promise.reject(new Error('unused')),
      decide: async () => ({
        content: JSON.stringify({
          p_deny: 90,
          risk_level: 'high',
          user_authorization: 'none',
          rationale: 'Not authorized.',
        }),
        modelName: 'checker',
        requestId: 'req_1',
        raw: '',
        traceSpans: [span],
      }),
      resolveDefaultDecisionModel: async () => 'checker',
    } as unknown as GatewayModelClient;
    const route = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: settings({ config: {}, posture: 'enforce', rules: [authorizationRule] }),
      modelClient,
      writeModelReviewTrace,
      newReviewId: () => 'rev_test',
      now: () => 1_000,
    });

    const response = await route.request(
      routePath,
      request(envelope(), {
        'x-otel-trace-id': traceId,
        'x-otel-parent-span-id': parentSpanId,
      }),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ decision: 'deny' });
    expect(writeModelReviewTrace).toHaveBeenCalledOnce();
    expect(writeModelReviewTrace).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org_1',
        projectId,
        traceId,
        spans: [span],
      }),
    );
  });

  it('does not write review traces when the hook supplied no trace context', async () => {
    const writeModelReviewTrace = vi.fn(async () => undefined);
    const modelClient = reviewer(90);
    const route = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: settings({ config: {}, posture: 'enforce', rules: [authorizationRule] }),
      modelClient,
      writeModelReviewTrace,
      newReviewId: () => 'rev_test',
      now: () => 1_000,
    });
    const response = await route.request(routePath, request(envelope()));
    expect(response.status).toBe(200);
    expect(writeModelReviewTrace).not.toHaveBeenCalled();
  });

  it('does not wait for a slow trace write before returning the decision', async () => {
    const traceId = 'a'.repeat(32);
    const parentSpanId = 'b'.repeat(16);
    let releaseWrite: () => void = () => undefined;
    const writeModelReviewTrace = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseWrite = resolve;
        }),
    );
    const span = {
      user_id: null,
      conversation_id: null,
      trace_id: traceId,
      span_id: 'c'.repeat(16),
      parent_span_id: parentSpanId,
      name: 'decision',
      kind: 'CLIENT' as const,
      start_ms: 0,
      end_ms: 1,
      status: 'OK' as const,
      attributes: {},
      resource_attributes: {},
      scope_name: null,
      events: [],
      user: null,
      gen_ai: null,
    };
    const modelClient = {
      chat: async () => Promise.reject(new Error('unused')),
      decide: async () => ({
        content: JSON.stringify({
          p_deny: 90,
          risk_level: 'high',
          user_authorization: 'none',
          rationale: 'Not authorized.',
        }),
        modelName: 'checker',
        requestId: 'req_1',
        raw: '',
        traceSpans: [span],
      }),
      resolveDefaultDecisionModel: async () => 'checker',
    } as unknown as GatewayModelClient;
    const route = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: settings({ config: {}, posture: 'enforce', rules: [authorizationRule] }),
      modelClient,
      writeModelReviewTrace,
      newReviewId: () => 'rev_test',
      now: () => 1_000,
    });

    // The write never resolves; the response must still come back promptly.
    const response = await route.request(
      routePath,
      request(envelope(), {
        'x-otel-trace-id': traceId,
        'x-otel-parent-span-id': parentSpanId,
      }),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ decision: 'deny' });
    expect(writeModelReviewTrace).toHaveBeenCalledOnce();
    releaseWrite();
  });

  it('still returns the decision when the trace write rejects', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const writeModelReviewTrace = vi.fn(async () => {
      throw new Error('telemetry store locked');
    });
    const span = { span_id: 'c'.repeat(16) };
    const modelClient = {
      chat: async () => Promise.reject(new Error('unused')),
      decide: async () => ({
        content: JSON.stringify({
          p_deny: 90,
          risk_level: 'high',
          user_authorization: 'none',
          rationale: 'Not authorized.',
        }),
        modelName: 'checker',
        requestId: 'req_1',
        raw: '',
        traceSpans: [span],
      }),
      resolveDefaultDecisionModel: async () => 'checker',
    } as unknown as GatewayModelClient;
    const route = createAgentHookGuardrailEvaluationRoutes({
      authResolver: authResolver(['guardrails:evaluate']),
      settings: settings({ config: {}, posture: 'enforce', rules: [authorizationRule] }),
      modelClient,
      writeModelReviewTrace,
      newReviewId: () => 'rev_test',
      now: () => 1_000,
    });
    const response = await route.request(
      routePath,
      request(envelope(), {
        'x-otel-trace-id': 'a'.repeat(32),
        'x-otel-parent-span-id': 'b'.repeat(16),
      }),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ decision: 'deny' });
    expect(writeModelReviewTrace).toHaveBeenCalledOnce();
    // Let the detached rejection handler run before restoring the spy.
    await vi.waitFor(() => expect(errorSpy).toHaveBeenCalled());
    errorSpy.mockRestore();
  });
});
