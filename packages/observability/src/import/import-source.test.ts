import { describe, expect, it } from 'vitest';
import { importFromFile } from './import-source.js';

const encoder = new TextEncoder();

describe('importFromFile', () => {
  it('imports normalized Provon span JSONL', async () => {
    const spans = [
      span({ trace_id: 'trace-1', span_id: 'span-1' }),
      span({ trace_id: 'trace-1', span_id: 'span-2', start_ms: 2, end_ms: 3 }),
    ];
    const result = await importFromFile({
      filename: 'spans.jsonl',
      bytes: encoder.encode(spans.map((item) => JSON.stringify(item)).join('\n')),
    });

    expect(result.format).toBe('provon-spans');
    expect(result.spans.map((item) => item.span_id)).toEqual(['span-1', 'span-2']);
    expect(result.rejected).toEqual([]);
  });

  it('does not misclassify generic transcript arrays as Provon spans', async () => {
    const result = await importFromFile({
      filename: 'messages.json',
      bytes: encoder.encode(
        JSON.stringify([{ role: 'user', content: 'Inspect the trace and explain the failure.' }]),
      ),
    });

    expect(result.spans).toEqual([]);
    expect(result.rejected).toEqual([{ index: -1, reason: 'unrecognized import format' }]);
  });
});

function span(overrides: Record<string, unknown> = {}) {
  return {
    trace_id: 'trace-1',
    span_id: 'span-1',
    name: 'agent',
    start_ms: 0,
    end_ms: 1,
    ...overrides,
  };
}
