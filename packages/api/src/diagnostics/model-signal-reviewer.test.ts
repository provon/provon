import { describe, expect, it, vi } from 'vitest';
import type { ReviewInput } from '@provon/diagnostics/review/review-request';
import { builtinDiagnostic } from '@provon/diagnostics/detectors/catalog';
import type { GatewayModelClient } from '../gateway/runtime/model-invoker.js';
import { ModelSignalReviewer } from './model-signal-reviewer.js';

type ReviewBundle = ReviewInput['bundle'];

const projectId = 'project-1';

describe('ModelSignalReviewer', () => {
  it('parses model assessments onto SignalVerdict[]', async () => {
    const { invoker, chat } = invokerReturning(
      JSON.stringify({
        verdicts: [
          {
            signalId: 'signal-1',
            disposition: 'confirmed',
            supportingFactIds: ['fact:0'],
            contradictingFactIds: [],
            causalRole: 'root_cause',
            parentSignalId: null,
          },
        ],
      }),
    );
    const reviewer = new ModelSignalReviewer({
      modelInvoker: invoker,
      projectOrganizations: { resolveOrganizationId: async () => 'org-1' },
    });

    const result = await reviewer.evaluate(
      { bundle: bundle(), model: 'frontier-judge' },
      projectId,
    );

    expect(chat).toHaveBeenCalledOnce();
    expect(result.reviewerRefs).toEqual(['model:frontier-judge']);
    expect(result.error == null).toBe(true);
    expect(result.verdicts).toHaveLength(1);
    expect(result.verdicts[0]!.disposition).toBe('confirmed');
  });

  it('builds a neutral request (compressed trajectory + signals + structuralRelations) with no rule metadata', async () => {
    const { invoker, chat } = invokerReturning(JSON.stringify({ verdicts: [] }));
    const reviewer = new ModelSignalReviewer({
      modelInvoker: invoker,
      projectOrganizations: { resolveOrganizationId: async () => 'org-1' },
    });

    await reviewer.evaluate({ bundle: bundle(), model: 'frontier-judge' }, projectId);

    const messages = chat.mock.calls[0]![0].messages;
    const userPayload = JSON.parse(messages![1]!.content as string);
    expect(userPayload.facts).toBeUndefined();
    expect(userPayload.trajectoryContext.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'message', factId: 'fact:0' })]),
    );
    expect(userPayload.signals).toHaveLength(1);
    expect(userPayload.structuralRelations).toEqual([]);
    // Detector provenance and rule-shaped metadata never reach the model.
    const signal = userPayload.signals[0];
    expect(signal.signalId).toBe('signal-1');
    for (const key of [
      'directFactRefs',
      'categoryKey',
      'severity',
      'title',
      'summary',
      'score',
      'confidence',
    ]) {
      expect(signal).not.toHaveProperty(key);
    }
    // Neutral facts ride the whitelisted facts bag.
    expect(signal.facts).toMatchObject({ claimedValue: 5 });
  });

  it('degrades without invoking the model when readiness requires setup', async () => {
    const { invoker, chat } = invokerReturning('{}');
    const resolve = vi.fn(async () => ({
      status: 'setup_required' as const,
      model: 'auto',
      reason: 'Enable Auto Router.',
    }));
    const reviewer = new ModelSignalReviewer({
      modelInvoker: invoker,
      modelReadiness: { resolve },
      defaultModel: 'auto',
      projectOrganizations: { resolveOrganizationId: async () => 'org-1' },
    });

    const result = await reviewer.evaluate({ bundle: bundle(), model: null }, projectId);

    expect(resolve).toHaveBeenCalledWith(projectId, {
      model: 'auto',
      features: ['json-mode'],
    });
    expect(chat).not.toHaveBeenCalled();
    expect(result.verdicts.every((a) => a.disposition === 'inconclusive')).toBe(true);
    expect(result.metadata).toMatchObject({
      reason: 'model_unavailable',
      model: 'auto',
      blockedReason: 'Enable Auto Router.',
    });
    // Fail-closed: model unavailability is an infra failure (not a model abstention),
    // so it surfaces as `error` for the engine to withhold loudly.
    expect(result.error).toBe('model_unavailable:Enable Auto Router.');
  });

  it('hard-fails (invalid_response) on an unparseable/non-JSON payload', async () => {
    const { invoker } = invokerReturning('the model rambled and returned no json object at all');
    const reviewer = new ModelSignalReviewer({
      modelInvoker: invoker,
      projectOrganizations: { resolveOrganizationId: async () => 'org-1' },
    });

    const result = await reviewer.evaluate(
      { bundle: bundle(), model: 'frontier-judge' },
      projectId,
    );

    // Unparseable is an execution failure, not a model abstention: the engine
    // must fail closed (zero findings) and count it as invalid_response.
    expect(result.verdicts.every((a) => a.disposition === 'inconclusive')).toBe(true);
    expect(result.error).toBe('invalid_response');
    expect(result.metadata).toMatchObject({ reason: 'invalid_response', model: 'frontier-judge' });
  });

  it('extracts JSON from code fences', async () => {
    const { invoker } = invokerReturning(
      '```json\n' +
        JSON.stringify({
          verdicts: [
            {
              signalId: 'signal-1',
              disposition: 'dismissed',
              supportingFactIds: [],
              contradictingFactIds: [],
              causalRole: 'independent',
              parentSignalId: null,
            },
          ],
        }) +
        '\n```',
    );
    const reviewer = new ModelSignalReviewer({
      modelInvoker: invoker,
      projectOrganizations: { resolveOrganizationId: async () => 'org-1' },
    });

    const result = await reviewer.evaluate(
      { bundle: bundle(), model: 'frontier-judge' },
      projectId,
    );
    expect(result.verdicts.find((a) => a.signalId === 'signal-1')?.disposition).toBe('dismissed');
  });

  it('makes one model call per conversation even when no rule fired (global discovery pass)', async () => {
    // Model-first dual-entry: an empty rule-signal bundle still triggers the
    // single conversation-level model call so the model can globally discover
    // issues the rules missed. There is no "no signals -> skip the model" path.
    const { invoker, chat } = invokerReturning('{}');
    const reviewer = new ModelSignalReviewer({
      modelInvoker: invoker,
      projectOrganizations: { resolveOrganizationId: async () => 'org-1' },
    });

    const result = await reviewer.evaluate(
      {
        bundle: {
          ...bundle(),
          signals: [],
          discoveryPolicy: 'whole_trajectory',
          discoverableCategories: [],
        },
        model: 'frontier-judge',
      },
      projectId,
    );

    expect(chat).toHaveBeenCalledTimes(1);
    expect(result.verdicts).toEqual([]);
    expect(result.error).toBeNull();
  });

  it('reviews with a decision model through typed questions and projects its answers', async () => {
    const decide = vi.fn(async (_input: unknown) => ({
      content: '{"answers":{}}',
      answers: {
        signal_0_verdict: { type: 'choice', choice: 'confirmed' },
        signal_0_benign: { type: 'choice', choice: 'none' },
      },
      modelName: 'subq/subq-snap-latest',
      requestId: 'req-1',
      raw: '{}',
    }));
    const chat = vi.fn();
    const reviewer = new ModelSignalReviewer({
      modelInvoker: { chat, decide, resolveDefaultDecisionModel: async () => null },
      projectOrganizations: { resolveOrganizationId: async () => 'org-1' },
    });

    const result = await reviewer.evaluate(
      { bundle: bundle(), model: 'subq/subq-snap-latest' },
      projectId,
    );

    expect(chat).not.toHaveBeenCalled();
    const call = decide.mock.calls[0]![0] as {
      answerProjection?: string;
      decision?: { state: string; questions: Record<string, unknown> };
    };
    expect(call.answerProjection).toBe('named-answers');
    expect(Object.keys(call.decision!.questions)).toEqual(['signal_0_verdict', 'signal_0_benign']);
    expect(JSON.parse(call.decision!.state).signals[0].mechanicalStatement).toBeUndefined();
    expect(result.metadata).toMatchObject({
      model: 'subq/subq-snap-latest',
      reviewMode: 'decision',
    });
    expect(result.verdicts[0]).toMatchObject({
      signalId: 'signal-1',
      disposition: 'confirmed',
      findingStatement: 'Agent reported a count that contradicts the search result.',
    });
  });

  it('falls back from auto to the default decision model when no chat model is connected', async () => {
    const decide = vi.fn(async () => ({
      content: '{}',
      answers: {
        signal_0_verdict: { type: 'choice', choice: 'dismissed' },
        signal_0_benign: { type: 'choice', choice: 'none' },
      },
      modelName: 'subq/subq-snap-latest',
      requestId: 'req-1',
      raw: '{}',
    }));
    const resolve = vi
      .fn()
      .mockResolvedValueOnce({
        status: 'setup_required',
        model: 'auto',
        reason: 'Connect a model.',
      })
      .mockResolvedValueOnce({ status: 'ready', model: 'subq/subq-snap-latest', reason: null });
    const reviewer = new ModelSignalReviewer({
      modelInvoker: {
        chat: vi.fn(),
        decide,
        resolveDefaultDecisionModel: async () => 'subq/subq-snap-latest',
      },
      modelReadiness: { resolve },
      defaultModel: 'auto',
      projectOrganizations: { resolveOrganizationId: async () => 'org-1' },
    });

    const result = await reviewer.evaluate({ bundle: bundle(), model: null }, projectId);

    expect(resolve).toHaveBeenNthCalledWith(1, projectId, {
      model: 'auto',
      features: ['json-mode'],
    });
    expect(resolve).toHaveBeenNthCalledWith(2, projectId, {
      model: 'subq/subq-snap-latest',
      features: ['json-mode'],
    });
    expect(result.metadata).toMatchObject({ model: 'subq/subq-snap-latest' });
    expect(result.verdicts[0]!.disposition).toBe('dismissed');
  });
});

function invokerReturning(content: string): {
  invoker: GatewayModelClient;
  chat: ReturnType<typeof vi.fn>;
} {
  const chat = vi.fn(async () => ({
    content,
    modelName: 'judge',
    requestId: 'req-1',
    raw: content,
  }));
  return {
    invoker: {
      chat,
      decide: chat,
      resolveDefaultDecisionModel: async () => null,
    },
    chat,
  };
}

function bundle(): ReviewBundle {
  const definition = builtinDiagnostic('tool-result-misread');
  return {
    conversationId: 'conv-1',
    policyVersion: 'cva-v1',
    facts: [
      {
        factId: 'fact:0',
        kind: 'tool_result',
        role: 'supporting',
        evidenceRole: 'tool_result',
        title: 'Search result',
        content: '0 rows',
        sequence: 3,
        sourceEventId: 'ev-1',
        evidenceRefs: [{ eventId: 'ev-1' }],
      },
    ],
    trajectoryContext: {
      originalMessageCount: 1,
      detailedMessageCount: 1,
      segmentCount: 0,
      contentChars: 6,
      truncatedMessageCount: 0,
      items: [
        {
          type: 'message',
          factId: 'fact:0',
          sourceEventId: 'ev-1',
          sequence: 3,
          kind: 'tool_result',
          title: 'Search result',
          status: 'success',
          toolName: 'search',
          evidenceDistance: 0,
          content: '0 rows',
          originalChars: 6,
          omittedChars: 0,
          truncated: false,
        },
      ],
    },
    signals: [
      {
        signalId: 'signal-1',
        categoryKey: 'tool-result-misread',
        mechanicalStatement: 'Agent reported a count that contradicts the search result.',
        reviewPolicy: {
          ...definition.review,
          categoryOptions: definition.review.allowedReclassifyTo.map((key) => {
            const target = builtinDiagnostic(key);
            return { type: key, label: target.label, description: target.description };
          }),
        },
        directFactRefs: ['ev-1'],
        facts: {
          claimedValue: 5,
          claimedEntity: 'rows',
          actualValue: 0,
          actualEntity: 'rows',
          actualCollectionPath: 'rows',
        },
      },
    ],
    signalEvidenceLinks: [
      {
        signalId: 'signal-1',
        factId: 'fact:0',
        evidenceRole: 'tool_result',
        polarity: 'supporting',
      },
    ],
    structuralRelations: [],
  };
}
