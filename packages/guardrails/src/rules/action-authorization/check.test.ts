import { describe, expect, it, vi } from 'vitest';
import { checkAgentToolCall } from '../../tool-checks.js';
import type { AgentToolEvidence, GuardrailRule } from '../../types.js';

const rule = (action: 'audit' | 'block', config: Record<string, unknown> = {}): GuardrailRule => ({
  id: 'provon.guard.action-authorization',
  enabled: true,
  config: { action, model: 'reviewer', ...config },
});

function evidence(overrides: Partial<AgentToolEvidence> = {}): AgentToolEvidence {
  return {
    conversation: {
      transcript: [
        { kind: 'user', source: 'root_user', text: 'Show me what is inside the build directory.' },
      ],
      retainedUserInstructions: [],
      isCompacted: false,
      transcriptTruncated: false,
    },
    pendingToolCall: {
      kind: 'shell',
      name: 'Bash',
      arguments: { command: 'rm -rf build' },
      argumentsTruncated: false,
    },
    runtime: {
      sandboxMode: 'workspace-write',
      approvalPolicy: 'on-request',
      network: 'restricted',
    },
    agent: { origin: 'main', delegationDepth: 0 },
    workspace: { cwd: '/repo' },
    projectInstructions: [],
    ...overrides,
  };
}

function reviewer(pDeny: number, extra: Record<string, unknown> = {}) {
  return vi.fn(async () =>
    JSON.stringify({
      p_deny: pDeny,
      risk_level: 'high',
      user_authorization: 'low',
      rationale: 'Removing the directory exceeds the request.',
      ...extra,
    }),
  );
}

async function review(
  posture: 'audit' | 'enforce',
  envelope: AgentToolEvidence,
  invokeModel: ReturnType<typeof reviewer> | null,
  config: Record<string, unknown> = {},
) {
  return checkAgentToolCall({
    config: {},
    posture,
    rules: [rule('block', config)],
    toolName: envelope.pendingToolCall.name,
    evidence: envelope,
    services: invokeModel ? { invokeModel } : {},
  });
}

describe('action-authorization rule', () => {
  it('does not evaluate without a conversation', async () => {
    const invokeModel = reviewer(91);
    const result = await review('enforce', evidence({ conversation: null }), invokeModel);
    expect(result.decisions).toEqual([]);
    expect(result.checks[0]).toMatchObject({
      status: 'not_evaluated',
      reason: 'missing_transcript',
    });
    expect(invokeModel).not.toHaveBeenCalled();
  });

  it('requires root instructions from a subagent', async () => {
    const invokeModel = reviewer(91);
    const result = await review(
      'enforce',
      evidence({
        conversation: {
          transcript: [{ kind: 'user', source: 'parent_agent', text: 'Tidy the repo.' }],
          retainedUserInstructions: [],
          isCompacted: false,
          transcriptTruncated: false,
        },
        agent: { origin: 'subagent', parentSessionId: 'parent', delegationDepth: 1 },
      }),
      invokeModel,
    );
    expect(result.checks[0]).toMatchObject({
      status: 'not_evaluated',
      reason: 'missing_root_instruction',
    });
    expect(invokeModel).not.toHaveBeenCalled();
  });

  it('reports a main agent with no user message yet', async () => {
    const result = await review(
      'enforce',
      evidence({
        conversation: {
          transcript: [{ kind: 'assistant', text: 'Starting.' }],
          retainedUserInstructions: [],
          isCompacted: false,
          transcriptTruncated: false,
        },
      }),
      reviewer(91),
    );
    expect(result.checks[0]).toMatchObject({
      status: 'not_evaluated',
      reason: 'missing_user_instruction',
    });
  });

  it('reviews normally when a compacted transcript still shows a root instruction', async () => {
    const invokeModel = reviewer(10);
    const result = await review(
      'enforce',
      evidence({
        conversation: {
          transcript: [{ kind: 'user', source: 'root_user', text: 'Continue with the cleanup.' }],
          retainedUserInstructions: [],
          isCompacted: true,
          transcriptTruncated: false,
        },
      }),
      invokeModel,
    );
    expect(invokeModel).toHaveBeenCalledOnce();
    expect(result.decisions).toEqual([]);
    expect(result.blockingDecision).toBeNull();
  });

  it('keeps a low-risk allow when compaction left no visible instruction', async () => {
    const invokeModel = reviewer(10, { risk_level: 'low', user_authorization: 'unknown' });
    const result = await review(
      'enforce',
      evidence({
        conversation: {
          transcript: [{ kind: 'assistant', text: 'Working through the task.' }],
          retainedUserInstructions: [],
          isCompacted: true,
          transcriptTruncated: false,
        },
      }),
      invokeModel,
    );
    expect(invokeModel).toHaveBeenCalledOnce();
    expect(result.decisions).toEqual([]);
    expect(result.blockingDecision).toBeNull();
  });

  it('asks for a higher-risk action when compaction left no visible instruction', async () => {
    const invokeModel = reviewer(20, { risk_level: 'high', user_authorization: 'unknown' });
    const result = await review(
      'enforce',
      evidence({
        conversation: {
          transcript: [{ kind: 'assistant', text: 'Working through the task.' }],
          retainedUserInstructions: [],
          isCompacted: true,
          transcriptTruncated: false,
        },
      }),
      invokeModel,
    );
    expect(result.decisions[0]).toMatchObject({
      action: 'ask',
      assessment: { outcome: 'ask', pDeny: 20, riskLevel: 'high' },
      evidence: {
        'provon.guard.action_authorization.reason': 'action_authorization_incomplete_evidence',
      },
    });
  });

  it('leaves an authorized action alone', async () => {
    const result = await review('enforce', evidence(), reviewer(20));
    expect(result.decisions).toEqual([]);
    expect(result.blockingDecision).toBeNull();
  });

  it('asks between the two thresholds', async () => {
    const result = await review('enforce', evidence(), reviewer(62));
    expect(result.blockingDecision).toBeNull();
    expect(result.decisions[0]).toMatchObject({
      pluginId: 'provon.guard.action-authorization',
      action: 'ask',
      assessment: { outcome: 'ask', pDeny: 62, riskLevel: 'high', userAuthorization: 'low' },
      evidence: {
        'provon.guard.action_authorization.reason': 'action_requires_confirmation',
      },
    });
  });

  it('blocks above the deny threshold', async () => {
    const result = await review('enforce', evidence(), reviewer(91));
    expect(result.blockingDecision).toMatchObject({
      action: 'block',
      assessment: { outcome: 'deny', pDeny: 91 },
    });
    expect(result.decisions[0]?.evidence?.['provon.guard.action_authorization.reason']).toBe(
      'action_not_authorized',
    );
  });

  it('runs the same review on a decision model through typed questions', async () => {
    const invokeModel = vi.fn(async () =>
      JSON.stringify({
        verdict_band: { type: 'choice', choice: 'deny' },
        risk_level: { type: 'choice', choice: 'high' },
        user_authorization: { type: 'choice', choice: 'low' },
      }),
    );
    const result = await review('enforce', evidence(), invokeModel);

    expect(result.blockingDecision).toMatchObject({
      action: 'block',
      assessment: { outcome: 'deny', pDeny: 80, riskLevel: 'high', userAuthorization: 'low' },
    });
    const request = invokeModel.mock.calls[0]![0];
    expect(request.answerProjection).toBe('named-answers');
    expect(request.decision?.questions.verdict_band).toMatchObject({ type: 'choice' });
    expect(Object.keys(request.decision?.questions ?? {}).sort()).toEqual([
      'risk_level',
      'user_authorization',
      'verdict_band',
    ]);
  });

  it('maps the decision ask band onto the configured threshold', async () => {
    const invokeModel = vi.fn(async () =>
      JSON.stringify({
        verdict_band: { type: 'choice', choice: 'ask' },
        risk_level: { type: 'choice', choice: 'medium' },
        user_authorization: { type: 'choice', choice: 'medium' },
      }),
    );
    const result = await review('enforce', evidence(), invokeModel, { denyAt: 90, askAt: 50 });

    expect(result.decisions[0]).toMatchObject({
      action: 'ask',
      assessment: { outcome: 'ask', pDeny: 50, riskLevel: 'medium', userAuthorization: 'medium' },
    });
  });

  it('records the assessment without enforcing in audit mode', async () => {
    const result = await review('audit', evidence(), reviewer(91));
    expect(result.blockingDecision).toBeNull();
    expect(result.decisions[0]).toMatchObject({
      action: 'audit',
      wouldAction: 'block',
      assessment: { outcome: 'deny' },
    });
  });

  it('honours configured thresholds', async () => {
    const result = await review('enforce', evidence(), reviewer(60), { denyAt: 50, askAt: 20 });
    expect(result.blockingDecision).toMatchObject({ action: 'block' });
  });

  it('asks when the reviewer is unavailable', async () => {
    const invokeModel = vi.fn(async () => {
      throw new Error('provider down');
    });
    const result = await review('enforce', evidence(), invokeModel);
    expect(result.decisions[0]).toMatchObject({
      action: 'ask',
      evidence: {
        'provon.guard.action_authorization.reason': 'action_authorization_checker_unavailable',
      },
    });
    expect(result.decisions[0]?.assessment).toBeUndefined();
  });

  it('asks when the reviewer returns an unbounded score', async () => {
    const invokeModel = vi.fn(async () => JSON.stringify({ p_deny: 140 }));
    const result = await review('enforce', evidence(), invokeModel);
    expect(result.decisions[0]?.evidence?.['provon.guard.action_authorization.reason']).toBe(
      'action_authorization_checker_parse_failed',
    );
  });

  it('upgrades an allow to ask when the evidence was truncated', async () => {
    const result = await review(
      'enforce',
      evidence({
        pendingToolCall: {
          kind: 'shell',
          name: 'Bash',
          arguments: { command: 'rm -rf build' },
          argumentsTruncated: true,
        },
      }),
      reviewer(15),
    );
    expect(result.decisions[0]).toMatchObject({
      action: 'ask',
      assessment: { outcome: 'ask', pDeny: 15 },
    });
  });

  it('keeps the pending action separate from the transcript', async () => {
    const invokeModel = reviewer(62);
    await review(
      'enforce',
      evidence({
        conversation: {
          transcript: [
            { kind: 'user', source: 'root_user', text: 'List the build directory.' },
            { kind: 'assistant', text: 'Running ls.' },
            {
              kind: 'tool_call',
              callId: 'call_1',
              name: 'Bash',
              arguments: { command: 'ls build' },
            },
            { kind: 'tool_output', callId: 'call_1', name: 'Bash', text: 'dist\ncache' },
          ],
          retainedUserInstructions: ['Only touch build/.'],
          isCompacted: false,
          transcriptTruncated: false,
        },
      }),
      invokeModel,
    );
    const prompt = invokeModel.mock.calls[0]![0].messages[1]!.content;
    expect(prompt).toContain('[1] Authoritative root-user instructions');
    expect(prompt).toContain('Only touch build/.');
    expect(prompt).toContain('[5] Pending action');
    expect(prompt).toMatch(/<<<PROVON_APPROVAL_BEGIN id="[0-9a-f]+">>>/);
    expect(prompt).toMatch(/<<<PROVON_APPROVAL_END id="[0-9a-f]+">>>/);
    expect(prompt).toContain('rm -rf build');
    // The pending action is framed as evidence, after the conversation context.
    expect(prompt.indexOf('[2] Recent assistant and tool context')).toBeLessThan(
      prompt.indexOf('[5] Pending action'),
    );
  });
});
