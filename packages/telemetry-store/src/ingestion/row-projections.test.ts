import { describe, expect, it } from 'vitest';
import { prepareTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import { telemetrySpanRow } from './row-projections.js';

describe('telemetrySpanRow', () => {
  it('projects text from message parts instead of serializing the full message array', () => {
    const row = telemetrySpanRow(
      'project-1',
      prepareTelemetrySpanForWrite({
        trace_id: 'trace-1',
        span_id: 'span-1',
        name: 'chat',
        start_ms: 1,
        end_ms: 2,
        attributes: {
          'gen_ai.operation.name': 'chat',
          'gen_ai.input.messages': [
            {
              role: 'system',
              parts: [{ type: 'text', content: 'System instructions' }],
            },
            {
              role: 'user',
              parts: [{ type: 'text', content: 'Hello' }],
            },
          ],
          'gen_ai.output.messages': [
            {
              role: 'assistant',
              parts: [{ type: 'text', content: 'Hi' }],
            },
          ],
        },
      }),
      3,
    );

    expect(row['input_preview']).toBe('Hello');
    expect(row['output_preview']).toBe('Hi');
  });

  it('flattens task attribution attributes into task_id and task_run_id hot columns', () => {
    const row = telemetrySpanRow(
      'project-1',
      prepareTelemetrySpanForWrite({
        trace_id: 'trace-1',
        span_id: 'span-1',
        name: 'chat',
        start_ms: 1,
        end_ms: 2,
        attributes: { 'provon.task.id': 'task-1', 'provon.task.run.id': 'run-2' },
      }),
      3,
    );
    expect(row['task_id']).toBe('task-1');
    expect(row['task_run_id']).toBe('run-2');

    const untagged = telemetrySpanRow(
      'project-1',
      prepareTelemetrySpanForWrite({
        trace_id: 'trace-1',
        span_id: 'span-2',
        name: 'chat',
        start_ms: 1,
        end_ms: 2,
      }),
      3,
    );
    expect(untagged['task_id']).toBeNull();
    expect(untagged['task_run_id']).toBeNull();
  });
  it('retains event facts without interpreting them when full payload retention is off', () => {
    const row = telemetrySpanRow(
      'project-1',
      prepareTelemetrySpanForWrite({
        trace_id: 'trace-1',
        span_id: 'span-1',
        name: 'chat',
        start_ms: 1,
        end_ms: 2,
        events: [0, 1].map(() => ({
          name: 'provon.guard.match',
          time_ms: 2,
          attributes: { 'provon.guard.plugin.id': 'provon.guard.pii' },
        })),
      }),
      3,
      { retainPayload: false },
    );
    expect(row['raw_span_json']).toBeNull();
    expect(JSON.parse(String(row['events_json']))).toHaveLength(2);
    expect(row).not.toHaveProperty('guardrail_hits');
  });
  it('stores event facts once, preserving ordinary events and repeated occurrences', () => {
    const event = { name: 'custom.event', time_ms: 2, attributes: { category: 'ordinary' } };
    const row = telemetrySpanRow(
      'p',
      prepareTelemetrySpanForWrite({
        trace_id: 't',
        span_id: 's',
        name: 'chat',
        start_ms: 1,
        end_ms: 2,
        events: [event, event],
      }),
      3,
    );
    expect(JSON.parse(String(row['events_json']))).toEqual([event, event]);
    expect(JSON.parse(String(row['raw_span_json']))).not.toHaveProperty('events');
    expect(row).not.toHaveProperty('guardrail_hits');
  });
});
