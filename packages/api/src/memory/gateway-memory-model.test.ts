import { describe, expect, it, vi } from 'vitest';
import { GatewayInvokeError } from '../gateway/invoke-error.js';
import type { GatewayModelClient } from '../gateway/runtime/model-invoker.js';
import { GatewayMemoryModel } from './gateway-memory-model.js';
import { MemoryModelUnavailableError } from './memory-extraction.js';

function modelClient(overrides: {
  chat: ReturnType<typeof vi.fn>;
  decide?: ReturnType<typeof vi.fn>;
}): GatewayModelClient {
  return {
    chat: overrides.chat,
    decide: overrides.decide ?? vi.fn(),
  } as unknown as GatewayModelClient;
}

function adapter(client: GatewayModelClient) {
  return new GatewayMemoryModel({
    modelClient: client,
    projectOrganizations: { resolveOrganizationId: vi.fn(async () => 'org_1') },
  });
}

describe('GatewayMemoryModel', () => {
  it('extracts through the chat port with a pinned model and forwards spans', async () => {
    const chat = vi.fn(async () => ({
      content: '{"memories":[]}',
      modelName: 'cheap',
      requestId: 'req_1',
      raw: '{}',
      traceSpans: [{ span_id: 'genai_span' }],
    }));
    const decide = vi.fn();
    const onTraceSpans = vi.fn();
    const model = adapter(modelClient({ chat, decide }));

    const content = await model.extract({
      projectId: 'p1',
      modelRef: 'cheap-model',
      system: 'sys',
      prompt: 'prompt',
      trace: { traceId: 'trace_1', parentSpanId: 'memory_span' },
      onTraceSpans,
    });

    expect(content).toBe('{"memories":[]}');
    expect(decide).not.toHaveBeenCalled();
    expect(chat).toHaveBeenCalledOnce();
    const input = chat.mock.calls[0]![0] as {
      model: string;
      jsonMode: boolean;
      temperature: number;
      messages: unknown;
      trace?: { traceId: string; parentSpanId: string; purpose: string };
    };
    expect(input.model).toBe('cheap-model');
    expect(input.jsonMode).toBe(true);
    expect(input.temperature).toBe(0);
    expect(input.messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'prompt' },
    ]);
    expect(input.trace).toEqual({
      traceId: 'trace_1',
      parentSpanId: 'memory_span',
      purpose: 'memory',
    });
    expect(onTraceSpans).toHaveBeenCalledWith([{ span_id: 'genai_span' }]);
  });

  it('routes an unpinned extraction model through Auto Router on chat', async () => {
    const chat = vi.fn(async () => ({
      content: '{"memories":[]}',
      modelName: 'auto-routed',
      requestId: 'req_2',
      raw: '{}',
    }));
    const decide = vi.fn();
    const client = modelClient({ chat, decide });
    const model = adapter(client);

    await model.extract({ projectId: 'p1', modelRef: null, system: 's', prompt: 'u' });

    expect(decide).not.toHaveBeenCalled();
    expect(chat).toHaveBeenCalledOnce();
    expect((chat.mock.calls[0]![0] as { model: string }).model).toBe('auto');
  });

  it('reports an unavailable extraction model as a configuration gap', async () => {
    const chat = vi.fn(async () => {
      throw new GatewayInvokeError(
        'UPSTREAM_NOT_CONFIGURED',
        'no upstream configured for any provider matching the requested model',
        404,
      );
    });
    const model = adapter(modelClient({ chat }));

    await expect(
      model.extract({ projectId: 'p1', modelRef: null, system: 's', prompt: 'u' }),
    ).rejects.toBeInstanceOf(MemoryModelUnavailableError);
  });

  it('propagates other model failures unchanged', async () => {
    const chat = vi.fn(async () => {
      throw new GatewayInvokeError('UPSTREAM_TIMEOUT', 'upstream timed out', 504);
    });
    const model = adapter(modelClient({ chat }));

    await expect(
      model.extract({ projectId: 'p1', modelRef: null, system: 's', prompt: 'u' }),
    ).rejects.toMatchObject({ code: 'UPSTREAM_TIMEOUT' });
  });
});
