import { describe, expect, it } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import { buildTraceSemanticProjection } from './semantic-projection.js';

describe('buildTraceSemanticProjection', () => {
  it('treats attributes-only chat spans as model calls', () => {
    const projection = buildTraceSemanticProjection({
      spans: [
        span({
          attributes: {
            'gen_ai.operation.name': 'chat',
            'gen_ai.provider.name': 'openai',
            'gen_ai.request.model': 'gpt-4o-mini',
            'gen_ai.request.temperature': 0.2,
            'gen_ai.request.max_tokens': 64,
            'gen_ai.response.finish_reasons': ['stop'],
            'gen_ai.usage.input_tokens': 12,
            'gen_ai.usage.output_tokens': 3,
            'gen_ai.input.messages': [{ role: 'user', content: 'Hello' }],
            'gen_ai.output.messages': [{ role: 'assistant', content: 'Hi' }],
          },
        }),
      ],
    });

    expect(projection).toMatchObject({ fidelity: 'full', model_call_count: 1 });
    expect(projection.steps).toHaveLength(1);
    expect(projection.steps[0]).toMatchObject({
      kind: 'model_call',
      span_type: 'inference',
      operation_name: 'chat',
      model_id: 'gpt-4o-mini',
      provider: 'openai',
      input_tokens: 12,
      output_tokens: 3,
      total_tokens: 15,
      prompt_tokens: 12,
      input_preview: 'Hello',
      output_preview: 'Hi',
      finish_reasons: ['stop'],
      model_params: {
        model: 'gpt-4o-mini',
        temperature: 0.2,
        max_tokens: 64,
      },
    });
  });

  it('does not treat a normalized inference fallback as model-call evidence', () => {
    const projection = buildTraceSemanticProjection({
      spans: [
        span({
          span_id: 'http-wrapper',
          name: 'POST /v1/responses',
          kind: 'SERVER',
          attributes: {
            'gen_ai.agent.name': 'deepseek-harness',
            'gen_ai.conversation.id': 'conversation-1',
            'gateway.operation.name': 'chat',
            'gateway.request.model': 'gpt-4o-mini',
            'gateway.usage.input_tokens': 12,
            'gateway.usage.output_tokens': 3,
          },
          gen_ai: {
            span_type: 'inference',
            operation_name: null,
            request: { model: null },
            response: { model: null },
            usage: { input_tokens: null, output_tokens: null },
            content: { input_messages: null, output_messages: null },
            agent: { id: null, name: 'deepseek-harness' },
          } as OTelSpan['gen_ai'],
        }),
      ],
    });

    expect(projection.model_call_count).toBe(0);
    expect(projection.steps).toEqual([
      expect.objectContaining({
        span_id: 'http-wrapper',
        kind: 'agent_invocation',
        span_type: null,
      }),
    ]);
  });

  it('keeps operation-only inference spans when content capture is disabled', () => {
    const projection = buildTraceSemanticProjection({
      spans: [
        span({
          span_id: 'sampled-chat',
          attributes: {
            'gen_ai.operation.name': 'chat',
            'gen_ai.agent.name': 'deepseek-harness',
          },
        }),
      ],
    });

    expect(projection.model_call_count).toBe(1);
    expect(projection.steps).toEqual([
      expect.objectContaining({
        span_id: 'sampled-chat',
        kind: 'model_call',
        span_type: 'inference',
        operation_name: 'chat',
      }),
    ]);
  });

  it('includes reconstructable inference spans even when operation name is missing', () => {
    const projection = buildTraceSemanticProjection({
      spans: [
        span({
          name: 'model request',
          attributes: {
            'gen_ai.request.model': 'gpt-4o-mini',
            'gen_ai.input.messages': [{ role: 'user', content: 'Draft an answer.' }],
          },
        }),
      ],
    });

    expect(projection.model_call_count).toBe(1);
    expect(projection.steps[0]).toMatchObject({
      kind: 'model_call',
      span_type: 'inference',
      model_id: 'gpt-4o-mini',
      input_preview: 'Draft an answer.',
    });
  });

  it('uses projected input and output previews when full message payloads are absent', () => {
    const projection = buildTraceSemanticProjection({
      spans: [
        span({
          attributes: {
            'gen_ai.operation.name': 'chat',
            'gen_ai.request.model': 'gpt-4o-mini',
            input: 'Projected input',
            output: 'Projected output',
          },
        }),
      ],
      fidelity: 'summary',
    });

    expect(projection).toMatchObject({
      fidelity: 'summary',
      steps: [{ input_preview: 'Projected input', output_preview: 'Projected output' }],
    });
  });
});

function span(partial: Partial<OTelSpan> = {}): OTelSpan {
  return {
    user_id: null,
    conversation_id: null,
    trace_id: 'trace_1',
    span_id: 'span_1',
    parent_span_id: null,
    name: 'chat gpt-4o-mini',
    kind: 'CLIENT',
    start_ms: 1,
    end_ms: 11,
    status: 'OK',
    attributes: {},
    resource_attributes: {},
    scope_name: null,
    events: [],
    user: null,
    gen_ai: null,
    ...partial,
  };
}
