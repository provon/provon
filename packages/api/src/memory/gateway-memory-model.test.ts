import { describe, expect, it, vi } from 'vitest';
import type { GatewayModelClient } from '../gateway/runtime/model-invoker.js';
import { GatewayMemoryModel } from './gateway-memory-model.js';

function modelClient(decide: ReturnType<typeof vi.fn>): GatewayModelClient {
  return {
    decide,
    chat: vi.fn(),
    resolveDefaultDecisionModel: vi.fn(async () => 'default-model'),
  } as unknown as GatewayModelClient;
}

function adapter(decide: ReturnType<typeof vi.fn>) {
  return new GatewayMemoryModel({
    modelClient: modelClient(decide),
    projectOrganizations: { resolveOrganizationId: vi.fn(async () => 'org_1') },
  });
}

describe('GatewayMemoryModel trace propagation', () => {
  it('tags the call purpose as memory and forwards collected spans', async () => {
    const decide = vi.fn(async () => ({
      content: '{"relevant":true}',
      modelName: 'cheap',
      requestId: 'req_1',
      raw: '{}',
      traceSpans: [{ span_id: 'genai_span' }],
    }));
    const onTraceSpans = vi.fn();
    const model = adapter(decide);

    const content = await model.screen({
      projectId: 'p1',
      modelRef: 'cheap-model',
      system: 'sys',
      prompt: 'prompt',
      trace: { traceId: 'trace_1', parentSpanId: 'memory_span' },
      onTraceSpans,
    });

    expect(content).toBe('{"relevant":true}');
    expect(decide).toHaveBeenCalledOnce();
    const input = decide.mock.calls[0]![0] as {
      model: string;
      trace?: { traceId: string; parentSpanId: string; purpose: string };
    };
    expect(input.model).toBe('cheap-model');
    expect(input.trace).toEqual({
      traceId: 'trace_1',
      parentSpanId: 'memory_span',
      purpose: 'memory',
    });
    expect(onTraceSpans).toHaveBeenCalledWith([{ span_id: 'genai_span' }]);
  });

  it('resolves the default decision model when no ref is pinned', async () => {
    const decide = vi.fn(async () => ({
      content: 'ok',
      modelName: null,
      requestId: 'r',
      raw: 'ok',
    }));
    const client = modelClient(decide);
    const model = new GatewayMemoryModel({
      modelClient: client,
      projectOrganizations: { resolveOrganizationId: vi.fn(async () => 'org_1') },
    });

    await model.extract({ projectId: 'p1', modelRef: null, system: 's', prompt: 'u' });

    expect(client.resolveDefaultDecisionModel).toHaveBeenCalledOnce();
    expect((decide.mock.calls[0]![0] as { model: string }).model).toBe('default-model');
  });
});
