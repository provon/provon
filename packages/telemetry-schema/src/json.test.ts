import { describe, expect, it } from 'vitest';
import { stableStringify, toJsonValue, validateJsonValue } from './json.js';

describe('bounded JSON values', () => {
  it('serializes stable JSON with recursively sorted object keys', () => {
    expect(
      stableStringify({
        z: 1,
        nested: { b: true, a: false },
        omitted: undefined,
        array: [{ y: 2, x: 1 }, undefined],
      }),
    ).toBe('{"array":[{"x":1,"y":2},null],"nested":{"a":false,"b":true},"z":1}');
  });

  it('accepts realistic GenAI message payloads', () => {
    const messages = [
      {
        role: 'system',
        content: [{ type: 'text', text: 'Answer with cited evidence.' }],
      },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Find checkout failures in production.' },
          { type: 'input_text', text: 'Focus on the last 30 minutes.' },
        ],
      },
      {
        role: 'assistant',
        tool_calls: [
          {
            id: 'call_search_1',
            type: 'function',
            function: {
              name: 'search_traces',
              arguments: {
                query: 'checkout failure',
                filters: { environment: 'production', status: 'ERROR' },
                limit: 5,
              },
            },
          },
        ],
      },
    ];

    expect(validateJsonValue(messages)).toEqual({ ok: true, reason: null });
  });

  it('parses realistic tool arguments JSON strings', () => {
    const toolArguments = {
      query: 'checkout failure after payment authorization',
      filters: {
        project_id: 'proj_live',
        environment: 'production',
        time_range: {
          from: '2026-06-29T14:00:00.000Z',
          to: '2026-06-29T14:30:00.000Z',
        },
      },
      include_snippets: true,
      limit: 5,
    };

    expect(toJsonValue(JSON.stringify(toolArguments))).toEqual(toolArguments);
  });

  it('accepts realistic retrieval documents with scores and metadata', () => {
    const retrievalDocuments = [
      {
        id: 'trace_01J2A8',
        score: 0.94,
        title: 'Checkout workflow failed after authorize_payment',
        metadata: {
          environment: 'production',
          service: 'checkout-agent',
          span_id: 'span_tool_1',
        },
      },
      {
        id: 'trace_01J2A9',
        score: 0.88,
        title: 'Payment provider timeout and retry',
        metadata: {
          environment: 'production',
          service: 'payment-router',
          span_id: 'span_model_2',
        },
      },
    ];

    expect(validateJsonValue(retrievalDocuments)).toEqual({ ok: true, reason: null });
  });
});
