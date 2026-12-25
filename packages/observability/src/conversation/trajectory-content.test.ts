import { describe, expect, it, vi } from 'vitest';
import type { JsonValue, OTelSpan } from '@provon/telemetry-schema';
import { getTrajectoryContent } from './trajectory-content.js';
import { trajectoryStepContentKey } from './trajectory-outline.js';
import type { TrajectoryStepContentRef } from './trajectory-outline.js';
import { prepareTelemetrySpanForWrite } from '../telemetry-span-write.js';
import type { BudgetedSpanResult, TracePayloadReader, TraceSpanKey } from '../trace/store.js';

const TEST_PROJECT_ID = 'protest';

function inferenceSpan(options: {
  traceId: string;
  spanId: string;
  startMs: number;
  inputMessages: readonly unknown[];
  outputMessages: readonly unknown[];
}): OTelSpan {
  return prepareTelemetrySpanForWrite({
    trace_id: options.traceId,
    span_id: options.spanId,
    parent_span_id: null,
    name: options.spanId,
    start_ms: options.startMs,
    end_ms: options.startMs + 1,
    conversation_id: null,
    attributes: {
      'gen_ai.operation.name': 'chat',
      'gen_ai.input.messages': [...options.inputMessages],
      'gen_ai.output.messages': [...options.outputMessages],
    },
  }).enrichedSpan;
}

function attributedSpan(options: {
  traceId: string;
  spanId: string;
  startMs: number;
  attributes: Record<string, unknown>;
}): OTelSpan {
  return prepareTelemetrySpanForWrite({
    trace_id: options.traceId,
    span_id: options.spanId,
    parent_span_id: null,
    name: options.spanId,
    start_ms: options.startMs,
    end_ms: options.startMs + 1,
    conversation_id: null,
    attributes: options.attributes,
  }).enrichedSpan;
}

/** Keyed reader double: replays the addressed spans; no whole-trace hydration. */
function keyedSpanReader(spansByKey: ReadonlyMap<string, OTelSpan>) {
  const listTraceSpansByKeys = vi.fn(
    async (_projectId: string, keys: readonly TraceSpanKey[]): Promise<OTelSpan[]> =>
      keys
        .map((key) => spansByKey.get(`${key.traceId}:${key.spanId}`))
        .filter((span): span is OTelSpan => span !== undefined),
  );
  const listTraceSpansForTraceIds = vi.fn(
    async (): Promise<BudgetedSpanResult> => ({ spans: [], truncated: false }),
  );
  const getConversationSpan = vi.fn(async (): Promise<OTelSpan | null> => null);
  return {
    listTraceSpansForTraceIds,
    listTraceSpansByKeys,
    getConversationSpan,
  } satisfies TracePayloadReader;
}

function stepRef(
  traceId: string,
  spanId: string,
  previousSpan: TrajectoryStepContentRef['previousSpan'] = null,
): TrajectoryStepContentRef {
  return { currentSpan: { traceId, spanId }, previousSpan };
}

describe('getTrajectoryContent (query orchestration)', () => {
  it('reads only the current span key and returns full message bodies', async () => {
    const userMessage: JsonValue = { role: 'user', content: 'Write the tests' };
    const assistantMessage: JsonValue = { role: 'assistant', content: 'I will write the tests.' };
    const inference = inferenceSpan({
      traceId: 'trace-1',
      spanId: 'llm-call',
      startMs: 10,
      inputMessages: [userMessage],
      outputMessages: [assistantMessage],
    });
    const tracePayloadReader = keyedSpanReader(new Map([['trace-1:llm-call', inference]]));
    const ref = stepRef('trace-1', 'llm-call');

    const contents = await getTrajectoryContent(tracePayloadReader, TEST_PROJECT_ID, [ref]);

    expect(tracePayloadReader.listTraceSpansByKeys).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      [{ traceId: 'trace-1', spanId: 'llm-call' }],
      expect.anything(),
    );
    expect(contents[trajectoryStepContentKey(ref)]).toEqual({
      input_messages: [userMessage],
      output_messages: [assistantMessage],
    });
  });

  it('reads the previous trace span and fills the tool-call continuation delta across traces', async () => {
    const userInput: JsonValue = { role: 'user', content: 'Read the README' };
    const assistantToolCall: JsonValue = {
      role: 'assistant',
      parts: [
        { type: 'tool_call', id: 'read-1', name: 'read', arguments: { file_path: 'README.md' } },
      ],
    };
    const toolResult: JsonValue = { role: 'tool', tool_call_id: 'read-1', content: '# Provon' };
    const stepOne = inferenceSpan({
      traceId: 'trace-1',
      spanId: 'step-1',
      startMs: 10,
      inputMessages: [userInput],
      outputMessages: [assistantToolCall],
    });
    // Put the next foreground inference in another trace to prove that the
    // content ref addresses both dependencies explicitly.
    const stepTwo = inferenceSpan({
      traceId: 'trace-2',
      spanId: 'step-2',
      startMs: 20,
      inputMessages: [userInput, assistantToolCall, toolResult],
      outputMessages: [{ role: 'assistant', content: 'The project is Provon.' }],
    });
    const tracePayloadReader = keyedSpanReader(
      new Map([
        ['trace-1:step-1', stepOne],
        ['trace-2:step-2', stepTwo],
      ]),
    );

    const firstRef = stepRef('trace-1', 'step-1');
    const secondRef = stepRef('trace-2', 'step-2', { traceId: 'trace-1', spanId: 'step-1' });
    const contents = await getTrajectoryContent(tracePayloadReader, TEST_PROJECT_ID, [
      firstRef,
      secondRef,
    ]);

    // Current and previous keys are requested once each; no whole-trace read.
    expect(tracePayloadReader.listTraceSpansByKeys).toHaveBeenCalledOnce();
    expect(tracePayloadReader.listTraceSpansByKeys).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      [
        { traceId: 'trace-1', spanId: 'step-1' },
        { traceId: 'trace-2', spanId: 'step-2' },
      ],
      expect.anything(),
    );
    expect(contents[trajectoryStepContentKey(firstRef)]).toEqual({
      input_messages: [userInput],
      output_messages: [assistantToolCall],
    });
    expect(contents[trajectoryStepContentKey(secondRef)]?.input_messages).toEqual([
      assistantToolCall,
      toolResult,
    ]);
    expect(contents[trajectoryStepContentKey(secondRef)]?.output_messages).toEqual([
      { role: 'assistant', content: 'The project is Provon.' },
    ]);
  });

  it('drops an unchanged system prompt from a stateless follow-up step', async () => {
    const system: JsonValue = {
      role: 'system',
      parts: [{ type: 'text', content: 'You are the reviewer subagent.' }],
    };
    const firstUser: JsonValue = { role: 'user', content: 'Review the contract.' };
    const secondUser: JsonValue = { role: 'user', content: 'Confirm the outcome.' };
    const stepOne = inferenceSpan({
      traceId: 'trace-1',
      spanId: 'step-1',
      startMs: 10,
      inputMessages: [system, firstUser],
      outputMessages: [{ role: 'assistant', content: 'Done.' }],
    });
    const stepTwo = inferenceSpan({
      traceId: 'trace-2',
      spanId: 'step-2',
      startMs: 20,
      inputMessages: [system, secondUser],
      outputMessages: [{ role: 'assistant', content: 'Recorded.' }],
    });
    const tracePayloadReader = keyedSpanReader(
      new Map([
        ['trace-1:step-1', stepOne],
        ['trace-2:step-2', stepTwo],
      ]),
    );
    const ref = stepRef('trace-2', 'step-2', { traceId: 'trace-1', spanId: 'step-1' });

    const contents = await getTrajectoryContent(tracePayloadReader, TEST_PROJECT_ID, [ref]);

    expect(contents[trajectoryStepContentKey(ref)]?.input_messages).toEqual([secondUser]);
  });

  it('dedupes refs and omits refs whose current span does not exist', async () => {
    const stepOne = inferenceSpan({
      traceId: 'trace-1',
      spanId: 'step-1',
      startMs: 10,
      inputMessages: [{ role: 'user', content: 'Read the README' }],
      outputMessages: [
        {
          role: 'assistant',
          parts: [
            {
              type: 'tool_call',
              id: 'read-1',
              name: 'read',
              arguments: { file_path: 'README.md' },
            },
          ],
        },
      ],
    });
    const tracePayloadReader = keyedSpanReader(new Map([['trace-1:step-1', stepOne]]));

    const ref = stepRef('trace-1', 'step-1');
    const missing = stepRef('trace-1', 'missing');
    const contents = await getTrajectoryContent(tracePayloadReader, TEST_PROJECT_ID, [
      ref,
      ref,
      missing,
    ]);

    expect(Object.keys(contents)).toEqual([trajectoryStepContentKey(ref)]);
    // The missing current key was still requested; the reader simply returns no span for it.
    expect(tracePayloadReader.listTraceSpansByKeys).toHaveBeenCalledWith(
      TEST_PROJECT_ID,
      [
        { traceId: 'trace-1', spanId: 'step-1' },
        { traceId: 'trace-1', spanId: 'missing' },
      ],
      expect.anything(),
    );
  });

  it('omits a referenced structural wrapper span that carries no inference model call', async () => {
    const wrapper = attributedSpan({
      traceId: 'trace-1',
      spanId: 'request-wrapper',
      startMs: 10,
      attributes: {
        'gateway.operation.name': 'chat',
        'gateway.request.model': 'kimi-k2.7-code',
        'gateway.usage.input_tokens': 100,
      },
    });
    const tracePayloadReader = keyedSpanReader(new Map([['trace-1:request-wrapper', wrapper]]));

    const contents = await getTrajectoryContent(tracePayloadReader, TEST_PROJECT_ID, [
      stepRef('trace-1', 'request-wrapper'),
    ]);

    // A non-model-call span contributes no content entry rather than a transcript.
    expect(Object.keys(contents)).toEqual([]);
  });
});
