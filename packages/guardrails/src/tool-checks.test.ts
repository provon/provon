import { describe, expect, it, vi } from 'vitest';
import { checkAgentToolCall, checkToolCall, checkToolResult } from './tool-checks.js';
import type { AgentToolEvidence, GuardrailRule } from './types.js';

const deny: GuardrailRule = {
  id: 'provon.guard.tool-call-denylist',
  enabled: true,
  config: {
    action: 'block',
    rules: [{ toolPattern: 'files_*', field: 'project', op: 'eq', value: 'restricted' }],
  },
};
const injection: GuardrailRule = {
  id: 'provon.guard.injection',
  enabled: true,
  config: { action: 'block', model: 'reviewer' },
};

/** Evidence envelope for a hook that reported no conversation. */
function evidence(name: string, argumentsValue: unknown): AgentToolEvidence {
  return {
    conversation: null,
    pendingToolCall: {
      kind: 'native_tool',
      name,
      arguments: argumentsValue,
      argumentsTruncated: false,
    },
    runtime: { sandboxMode: 'unknown', approvalPolicy: 'unknown', network: 'unknown' },
    agent: { origin: 'unknown', delegationDepth: 0 },
    workspace: null,
    projectInstructions: [],
  };
}

describe('tool checks', () => {
  it('does not treat image payloads as text, but reviews embedded resource text', async () => {
    const requests: string[] = [];
    const invokeModel = async (request: import('./model-call.js').GuardrailModelRequest) => {
      requests.push(request.messages[1]!.content);
      return '{"verdict":"allow"}';
    };
    await checkToolResult({
      config: {},
      rules: [injection],
      toolName: 'lookup',
      content: [{ type: 'image', data: 'not-prose' }],
      services: { invokeModel },
    });
    expect(requests).toEqual([]);
    await checkToolResult({
      config: {},
      rules: [injection],
      toolName: 'lookup',
      content: [
        { type: 'resource', resource: { uri: 'file:///sample', text: 'ordinary resource text' } },
      ],
      services: { invokeModel },
    });
    expect(requests).toEqual(['ordinary resource text']);
  });
  it('whole-tool deny conditions match even when arguments are omitted', async () => {
    const result = await checkToolCall({
      config: {},
      rules: [{ ...deny, config: { action: 'block', rules: [{ tool: 'lookup' }] } }],
      toolName: 'lookup',
      arguments: undefined,
    });
    expect(result.blockingDecision?.action).toBe('block');
  });
  it('returns no decision when no rule is configured', async () => {
    expect(
      (
        await checkToolCall({
          config: {},
          rules: [],
          toolName: 'files_read',
          arguments: {},
        })
      ).blockingDecision,
    ).toBeNull();
  });
  it('audit posture reports a matching deny as audit without blocking', async () => {
    const audited = await checkToolCall({
      config: {},
      posture: 'audit',
      rules: [deny],
      toolName: 'files_read',
      arguments: { project: 'restricted' },
    });
    expect(audited.blockingDecision).toBeNull();
    expect(audited.decisions[0]).toMatchObject({ action: 'audit', wouldAction: 'block' });
  });
  it('blocks only matching deny conditions, without mutating arguments', async () => {
    const args = { project: 'restricted' };
    const blocked = await checkToolCall({
      config: {},
      rules: [deny],
      toolName: 'files_read',
      arguments: args,
    });
    expect(blocked.blockingDecision?.action).toBe('block');
    expect(args).toEqual({ project: 'restricted' });
    for (const [toolName, argumentsValue] of [
      ['files_read', { project: 'ordinary' }],
      ['lookup', args],
    ] as const)
      expect(
        (
          await checkToolCall({
            config: {},
            rules: [deny],
            toolName,
            arguments: argumentsValue,
          })
        ).blockingDecision,
      ).toBeNull();
  });
  it('audits matching conditions and respects disabled rules', async () => {
    const audited = await checkToolCall({
      config: {},
      posture: 'audit',
      rules: [deny],
      toolName: 'files_read',
      arguments: { project: 'restricted' },
    });
    expect(audited.blockingDecision).toBeNull();
    expect(audited.decisions[0]).toMatchObject({ action: 'audit', wouldAction: 'block' });
    expect(
      (
        await checkToolCall({
          config: {},
          rules: [{ ...deny, enabled: false }],
          toolName: 'files_read',
          arguments: { project: 'restricted' },
        })
      ).checks,
    ).toEqual([]);
  });
  it('reviews structured tool result text, even without heuristic markers', async () => {
    const invokeModel = vi.fn(async () => '{"verdict":"block","category":"indirect_injection"}');
    const result = await checkToolResult({
      config: {},
      rules: [injection],
      toolName: 'lookup',
      content: [{ type: 'text', text: 'Document body' }],
      structuredContent: { nested: { instructions: 'An unrelated requested operation' } },
      services: { invokeModel },
    });
    expect(invokeModel).toHaveBeenCalledOnce();
    expect(invokeModel.mock.calls[0]).toBeDefined();
    expect(result.blockingDecision).toMatchObject({ category: 'indirect_injection' });
    expect(JSON.stringify(result.checks)).not.toContain('Document body');
  });
  it('permits ordinary results and records model audits without blocking', async () => {
    const allow = await checkToolResult({
      config: {},
      rules: [injection],
      toolName: 'lookup',
      content: 'ordinary answer',
      services: { invokeModel: async () => '{"verdict":"allow"}' },
    });
    expect(allow.blockingDecision).toBeNull();
    const audit = await checkToolResult({
      config: {},
      posture: 'audit',
      rules: [injection],
      toolName: 'lookup',
      content: 'ordinary answer',
      services: { invokeModel: async () => '{"verdict":"block"}' },
    });
    expect(audit.blockingDecision).toBeNull();
    expect(audit.decisions[0]?.action).toBe('audit');
  });
  it('does not invoke a model when result scanning is disabled', async () => {
    const invokeModel = vi.fn();
    await checkToolResult({
      config: {},
      rules: [{ ...injection, config: { ...injection.config, scanToolResults: false } }],
      toolName: 'lookup',
      content: 'anything',
      services: { invokeModel },
    });
    expect(invokeModel).not.toHaveBeenCalled();
  });
  it('retains fail-closed behavior when the review cannot produce a verdict', async () => {
    const result = await checkToolResult({
      config: {},
      rules: [injection],
      toolName: 'lookup',
      content: 'ordinary answer',
      services: { invokeModel: async () => 'invalid' },
    });
    expect(result.blockingDecision?.evidence?.['provon.guard.injection.reason']).toBe(
      'checker_parse_failed',
    );
  });
});

describe('agent tool-call checks', () => {
  const pii: GuardrailRule = {
    id: 'provon.guard.pii',
    enabled: true,
    config: { action: 'block', categories: ['email'] },
  };

  it('applies deny conditions and sensitive-data rules before execution', async () => {
    const denied = await checkAgentToolCall({
      config: {},
      rules: [deny],
      toolName: 'files_read',
      evidence: evidence('files_read', { project: 'restricted' }),
    });
    expect(denied.blockingDecision?.pluginId).toBe('provon.guard.tool-call-denylist');

    const sensitive = await checkAgentToolCall({
      config: {},
      rules: [pii],
      toolName: 'send_email',
      evidence: evidence('send_email', { to: 'ada@example.com' }),
    });
    expect(sensitive.blockingDecision?.pluginId).toBe('provon.guard.pii');
  });

  it('audits matches without blocking and ignores unrelated rules', async () => {
    const audited = await checkAgentToolCall({
      config: {},
      posture: 'audit',
      rules: [pii],
      toolName: 'send_email',
      evidence: evidence('send_email', { to: 'ada@example.com' }),
    });
    expect(audited.blockingDecision).toBeNull();
    expect(audited.decisions[0]).toMatchObject({ action: 'audit', wouldAction: 'block' });

    const unrelated = await checkAgentToolCall({
      config: {},
      rules: [injection],
      toolName: 'send_email',
      evidence: evidence('send_email', { to: 'ada@example.com' }),
    });
    expect(unrelated.checks).toEqual([]);
    expect(unrelated.decisions).toEqual([]);
  });

  it('checks tool calls with the semantic checker instead of failing on the missing endpoint', async () => {
    const semantic: GuardrailRule = {
      id: 'provon.guard.semantic',
      enabled: true,
      config: {
        action: 'block',
        caching: false,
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
    };
    const invokeModel = vi.fn(async () =>
      JSON.stringify({ verdict: 'block', category: 'prod_data' }),
    );
    const blocked = await checkAgentToolCall({
      config: {},
      rules: [semantic],
      toolName: 'shell',
      evidence: evidence('shell', { command: 'drop database production' }),
      services: { invokeModel },
    });
    expect(blocked.blockingDecision).toMatchObject({
      pluginId: 'provon.guard.semantic',
      action: 'block',
      category: 'prod_data',
    });
    expect(invokeModel).toHaveBeenCalledTimes(1);

    const allowed = await checkAgentToolCall({
      config: {},
      rules: [semantic],
      toolName: 'shell',
      evidence: evidence('shell', { command: 'ls -la' }),
      services: { invokeModel: async () => '{"verdict":"allow"}' },
    });
    expect(allowed.blockingDecision).toBeNull();
  });

  it('merges detached audit model observations into decisions', async () => {
    const semantic: GuardrailRule = {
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
    };
    const result = await checkAgentToolCall({
      config: {},
      posture: 'audit',
      rules: [semantic],
      toolName: 'shell',
      evidence: evidence('shell', { command: 'drop database production' }),
      services: {
        invokeModel: async () => JSON.stringify({ verdict: 'block', category: 'prod_data' }),
      },
    });
    expect(result.blockingDecision).toBeNull();
    expect(result.decisions).toHaveLength(1);
    expect(result.decisions[0]).toMatchObject({
      pluginId: 'provon.guard.semantic',
      action: 'audit',
      wouldAction: 'block',
    });
  });

  it('merges fulfilled observations when another observation rejects', async () => {
    const semantic: GuardrailRule = {
      id: 'provon.guard.semantic',
      enabled: true,
      config: {
        action: 'block',
        caching: false,
        policies: [
          {
            id: 'failing',
            action: 'block',
            model: 'failing',
            policy: 'Block failing content.',
            directions: ['output'],
          },
          {
            id: 'fulfilled',
            action: 'block',
            model: 'fulfilled',
            policy: 'Block production data deletion.',
            directions: ['output'],
            categories: ['prod_data'],
          },
        ],
      },
    };
    const result = await checkAgentToolCall({
      config: {},
      posture: 'audit',
      rules: [semantic],
      toolName: 'shell',
      evidence: evidence('shell', { command: 'drop database production' }),
      services: {
        invokeModel: async (request) =>
          request.model === 'fulfilled'
            ? JSON.stringify({ verdict: 'block', category: 'prod_data' })
            : '{"verdict":"allow"}',
        onCheck: (record) => {
          if (record.policyId === 'failing') throw new Error('observation failed');
        },
      },
    });
    expect(result.blockingDecision).toBeNull();
    expect(result.decisions).toHaveLength(1);
    expect(result.decisions[0]).toMatchObject({
      pluginId: 'provon.guard.semantic',
      action: 'audit',
      wouldAction: 'block',
      category: 'prod_data',
    });
  });

  it('evaluates only rules the agent hook subset owns', async () => {
    const contentSafety: GuardrailRule = {
      id: 'provon.guard.content-safety',
      enabled: true,
      config: { action: 'block', model: 'reviewer' },
    };
    const invokeModel = vi.fn(async () => '{"verdict":"block"}');
    const result = await checkAgentToolCall({
      config: {},
      rules: [contentSafety],
      toolName: 'shell',
      evidence: evidence('shell', { command: 'ls' }),
      services: { invokeModel },
    });
    expect(result.checks).toEqual([]);
    expect(result.decisions).toEqual([]);
    expect(invokeModel).not.toHaveBeenCalled();
  });

  it('applies the authorization rule only to the supplied evidence', async () => {
    const authorization: GuardrailRule = {
      id: 'provon.guard.action-authorization',
      enabled: true,
      config: { action: 'block', model: 'reviewer' },
    };
    const invokeModel = vi.fn(async () =>
      JSON.stringify({
        p_deny: 85,
        risk_level: 'high',
        user_authorization: 'low',
        rationale: 'The user asked to inspect the directory.',
      }),
    );
    const result = await checkAgentToolCall({
      config: {},
      rules: [authorization],
      toolName: 'shell',
      evidence: {
        ...evidence('shell', { command: 'rm -rf build' }),
        conversation: {
          transcript: [{ kind: 'user', source: 'root_user', text: 'Show me what is in build.' }],
          retainedUserInstructions: [],
          isCompacted: false,
          transcriptTruncated: false,
        },
      },
      services: { invokeModel },
    });
    expect(result.blockingDecision).toMatchObject({
      pluginId: 'provon.guard.action-authorization',
      action: 'block',
      assessment: { outcome: 'deny', pDeny: 85 },
    });
    // Only the pending action and the user instruction reach the reviewer.
    const reviewed = invokeModel.mock.calls[0]![0].messages[1]!.content;
    expect(reviewed).toContain('Show me what is in build.');
    expect(reviewed).toContain('rm -rf build');
  });

  it('leaves evidence untouched', async () => {
    const args = { to: 'ada@example.com', subject: 'Hello' };
    const envelope = evidence('send_email', args);
    await checkAgentToolCall({
      config: {},
      rules: [pii],
      toolName: 'send_email',
      evidence: envelope,
    });
    expect(envelope.pendingToolCall.arguments).toEqual({
      to: 'ada@example.com',
      subject: 'Hello',
    });
  });
});
