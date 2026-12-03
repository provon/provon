import type { AttributeValue, OTelSpan, SpanStatusCode } from '@provon/telemetry-schema';
import type { SessionEvent } from './dsh-types.js';
import {
  argumentsText,
  asRecord,
  numberField,
  recordField,
  stringField,
  textFromContent,
  truncate,
  truncateJson,
  usageAttributes,
} from './content.js';
import { spanIdFor, traceIdFor } from './ids.js';
import { makeSpan } from './otel.js';

type TraceContent = 'full' | 'summary';

export interface SessionTraceOptions {
  sessionId: string;
  content: TraceContent;
  resourceAttributes(): Record<string, AttributeValue>;
  sink(spans: readonly OTelSpan[]): void;
  onTrace?(traceId: string): void;
}

interface StepState {
  startMs: number;
  chatSpanId?: string;
}

interface PendingTool {
  callId: string;
  name: string;
  arguments: string;
  startMs: number;
  step: number;
}

class TurnTrace {
  readonly steps = new Map<number, StepState>();
  readonly tools = new Map<string, PendingTool>();
  readonly spans: OTelSpan[] = [];
  readonly traceId: string;
  readonly rootSpanId: string;
  model?: string;
  provider?: string;
  readonly userMessages: string[] = [];

  constructor(
    readonly number: number,
    readonly startMs: number,
    sessionId: string,
  ) {
    this.traceId = traceIdFor(['dsh', sessionId, String(number)]);
    this.rootSpanId = spanIdFor(['dsh', sessionId, String(number), 'root']);
  }

  ensureStep(step: number, time: number): StepState {
    const existing = this.steps.get(step);
    if (existing) return existing;
    const created: StepState = { startMs: time };
    this.steps.set(step, created);
    return created;
  }

  rememberUserText(text: string): void {
    if (!text) return;
    this.userMessages.push(truncate(text));
    if (this.userMessages.length > 8) this.userMessages.splice(0, this.userMessages.length - 8);
  }
}

/**
 * Projects one session's committed events into per-turn OTel traces: one root
 * `invoke_agent` span, a `chat` span per model settlement, and one
 * `execute_tool` span per completed call. Spans leave at turn end so a partial
 * turn never appears as a healthy run.
 */
export class SessionTrace {
  private readonly turns = new Map<number, TurnTrace>();
  private currentTurn: number | undefined;

  constructor(private readonly options: SessionTraceOptions) {}

  handle(event: SessionEvent): void {
    switch (event.type) {
      case 'turn/start': {
        const turn = numberField(event.data, 'turn') ?? 0;
        this.currentTurn = turn;
        this.turnFor(turn, event.time);
        break;
      }
      case 'turn/end':
        this.finishTurn(event);
        break;
      case 'step/start':
        this.stepStart(event);
        break;
      case 'request/header':
        this.requestHeader(event);
        break;
      case 'user/message':
        this.userMessage(event);
        break;
      case 'assistant/message':
        this.assistantMessage(event);
        break;
      case 'assistant/attempt':
        this.assistantAttempt(event);
        break;
      case 'tool/call':
        this.toolCall(event);
        break;
      case 'tool/result':
        this.toolResult(event);
        break;
      default:
        break;
    }
  }

  /** Close any open turns as interrupted when the session leaves the registry. */
  dispose(now: number): void {
    for (const turn of [...this.turns.values()]) {
      this.emitTurn(turn, now, { kind: 'interrupted' });
    }
    this.turns.clear();
  }

  private turnFor(turnNumber: number | undefined, time: number): TurnTrace {
    const number = turnNumber ?? 0;
    const existing = this.turns.get(number);
    if (existing) return existing;
    const created = new TurnTrace(number, time, this.options.sessionId);
    this.turns.set(number, created);
    return created;
  }

  private turnNumber(event: SessionEvent): number {
    const explicit = numberField(event.data, 'turn');
    if (explicit !== undefined) return explicit;
    return this.currentTurn ?? 0;
  }

  private stepStart(event: SessionEvent): void {
    const turn = this.turnFor(this.turnNumber(event), event.time);
    turn.ensureStep(numberField(event.data, 'step') ?? 0, event.time);
  }

  private requestHeader(event: SessionEvent): void {
    const turn = this.turnFor(this.turnNumber(event), event.time);
    const config = recordField(recordField(event.data, 'header'), 'config');
    const provider = stringField(config, 'provider');
    const model = stringField(config, 'model');
    if (provider) turn.provider = provider;
    if (model) turn.model = model;
  }

  private userMessage(event: SessionEvent): void {
    if (this.currentTurn === undefined) return;
    const turn = this.turns.get(this.currentTurn);
    if (!turn) return;
    const text = textFromContent(asRecord(event.data)?.content);
    turn.rememberUserText(text);
  }

  private assistantMessage(event: SessionEvent): void {
    const turn = this.turnFor(this.turnNumber(event), event.time);
    const stepNumber = numberField(event.data, 'step') ?? 0;
    const step = turn.ensureStep(stepNumber, event.time);
    const spanId =
      step.chatSpanId ??
      spanIdFor(['dsh', this.options.sessionId, String(turn.number), 'chat', String(stepNumber)]);
    step.chatSpanId = spanId;

    const message = recordField(event.data, 'message');
    const output = textFromContent(message?.content);
    const interrupted = asRecord(event.data)?.interrupted === true;
    const attributes: Record<string, AttributeValue> = {
      'gen_ai.operation.name': 'chat',
      'gen_ai.conversation.id': this.options.sessionId,
      'provon.dsh.turn': turn.number,
      'provon.dsh.step': stepNumber,
      ...usageAttributes(asRecord(event.data)?.usage),
    };
    if (turn.provider) attributes['gen_ai.provider.name'] = turn.provider;
    if (turn.model) {
      attributes['gen_ai.request.model'] = turn.model;
      attributes['gen_ai.response.model'] = turn.model;
    }
    if (this.options.content === 'full') {
      const input = turn.userMessages.join('\n');
      if (input) attributes['gen_ai.input.messages'] = [{ role: 'user', content: truncate(input) }];
      if (output) {
        attributes['gen_ai.output.messages'] = [{ role: 'assistant', content: truncate(output) }];
      }
    } else {
      attributes['provon.content.redacted'] = true;
    }
    if (interrupted) attributes['error.type'] = 'interrupted';

    turn.spans.push(
      makeSpan({
        traceId: turn.traceId,
        spanId,
        parentSpanId: turn.rootSpanId,
        name: 'chat',
        kind: 'INTERNAL',
        startMs: step.startMs,
        endMs: event.time,
        status: interrupted ? 'ERROR' : 'OK',
        attributes,
        conversationId: this.options.sessionId,
        resourceAttributes: this.options.resourceAttributes(),
      }),
    );
  }

  private assistantAttempt(event: SessionEvent): void {
    const turn = this.turnFor(this.turnNumber(event), event.time);
    const stepNumber = numberField(event.data, 'step') ?? 0;
    const step = turn.ensureStep(stepNumber, event.time);
    const attributes: Record<string, AttributeValue> = {
      'gen_ai.operation.name': 'chat',
      'gen_ai.conversation.id': this.options.sessionId,
      'provon.dsh.turn': turn.number,
      'provon.dsh.step': stepNumber,
      'provon.dsh.attempt.failed': true,
      'error.type': 'attempt_failed',
    };
    if (turn.provider) attributes['gen_ai.provider.name'] = turn.provider;
    if (turn.model) attributes['gen_ai.request.model'] = turn.model;

    turn.spans.push(
      makeSpan({
        traceId: turn.traceId,
        spanId: spanIdFor([
          'dsh',
          this.options.sessionId,
          String(turn.number),
          'attempt',
          String(event.seq),
        ]),
        parentSpanId: turn.rootSpanId,
        name: 'chat attempt',
        kind: 'INTERNAL',
        startMs: step.startMs,
        endMs: event.time,
        status: 'ERROR',
        attributes,
        conversationId: this.options.sessionId,
        resourceAttributes: this.options.resourceAttributes(),
      }),
    );
  }

  private toolCall(event: SessionEvent): void {
    const turn = this.turnFor(this.turnNumber(event), event.time);
    const callId = stringField(event.data, 'callId') ?? `call-${event.seq}`;
    const rawArguments = asRecord(event.data)?.arguments;
    turn.tools.set(callId, {
      callId,
      name: stringField(event.data, 'name') ?? 'unknown',
      arguments: argumentsText(rawArguments),
      startMs: event.time,
      step: numberField(event.data, 'step') ?? 0,
    });
  }

  private toolResult(event: SessionEvent): void {
    const turn = this.turnFor(this.turnNumber(event), event.time);
    const message = recordField(event.data, 'message');
    const callId =
      stringField(message, 'toolCallId') ??
      stringField(recordField(message, 'source'), 'callId') ??
      `call-${event.seq}`;
    const pending = turn.tools.get(callId);
    const stepNumber = pending?.step ?? numberField(event.data, 'step') ?? 0;
    const step = turn.steps.get(stepNumber);
    const resultText = textFromContent(message?.content);
    const failure = recordField(event.data, 'error');
    const isError = message?.isError === true || Boolean(failure);

    const attributes: Record<string, AttributeValue> = {
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.conversation.id': this.options.sessionId,
      'gen_ai.tool.name': pending?.name ?? 'unknown',
      'gen_ai.tool.call.id': callId,
      'provon.dsh.turn': turn.number,
      'provon.dsh.step': stepNumber,
    };
    if (this.options.content === 'full') {
      attributes['gen_ai.tool.call.arguments'] = truncateJson(pending?.arguments ?? '');
      attributes['gen_ai.tool.call.result'] = truncate(resultText);
    } else {
      attributes['provon.content.redacted'] = true;
    }
    if (isError) {
      attributes['error.type'] = stringField(failure, 'code') ?? 'tool_error';
      const reason = stringField(failure, 'reason') ?? resultText;
      if (reason) attributes['error.message'] = truncate(reason);
    }

    turn.spans.push(
      makeSpan({
        traceId: turn.traceId,
        spanId: spanIdFor(['dsh', this.options.sessionId, String(turn.number), 'tool', callId]),
        parentSpanId: step?.chatSpanId ?? turn.rootSpanId,
        name: `execute_tool ${pending?.name ?? 'unknown'}`,
        kind: 'CLIENT',
        startMs: pending?.startMs ?? event.time,
        endMs: event.time,
        status: isError ? 'ERROR' : 'OK',
        attributes,
        conversationId: this.options.sessionId,
        resourceAttributes: this.options.resourceAttributes(),
      }),
    );
    if (pending) turn.tools.delete(callId);
  }

  private finishTurn(event: SessionEvent): void {
    const turn = this.turns.get(this.turnNumber(event));
    if (!turn) return;
    const reason = recordField(event.data, 'reason');
    this.emitTurn(turn, event.time, {
      kind: stringField(reason, 'kind') ?? 'completed',
      error: recordField(reason, 'error'),
      abortReason: recordField(reason, 'reason'),
    });
  }

  private emitTurn(
    turn: TurnTrace,
    endMs: number,
    reason: {
      kind: string;
      error?: Record<string, unknown>;
      abortReason?: Record<string, unknown>;
    },
  ): void {
    const status: SpanStatusCode =
      reason.kind === 'completed' || reason.kind === 'max-tokens' ? 'OK' : 'ERROR';
    const attributes: Record<string, AttributeValue> = {
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.agent.id': 'deepseek-harness',
      'gen_ai.agent.name': 'DeepSeek Harness',
      'gen_ai.conversation.id': this.options.sessionId,
      'provon.dsh.turn': turn.number,
      'provon.dsh.turn.end_reason': reason.kind,
    };
    if (turn.provider) attributes['gen_ai.provider.name'] = turn.provider;
    if (turn.model) {
      attributes['gen_ai.request.model'] = turn.model;
      attributes['gen_ai.response.model'] = turn.model;
    }
    if (this.options.content === 'full') {
      const input = turn.userMessages.join('\n');
      if (input) attributes['gen_ai.input.messages'] = [{ role: 'user', content: truncate(input) }];
    } else {
      attributes['provon.content.redacted'] = true;
    }
    if (reason.kind === 'max-tokens') {
      attributes['gen_ai.response.finish_reasons'] = ['max-tokens'];
    }
    if (reason.kind === 'error') {
      attributes['error.type'] = stringField(reason.error, 'code') ?? 'error';
      const message = stringField(reason.error, 'message');
      if (message) attributes['error.message'] = truncate(message);
    }
    if (reason.kind === 'aborted') {
      attributes['error.type'] = 'aborted';
      attributes['error.message'] = stringField(reason.abortReason, 'kind') ?? 'aborted';
    }
    if (reason.kind === 'blocked') attributes['error.type'] = 'blocked';
    if (reason.kind === 'interrupted') attributes['error.type'] = 'interrupted';

    for (const pending of turn.tools.values()) {
      turn.spans.push(
        makeSpan({
          traceId: turn.traceId,
          spanId: spanIdFor([
            'dsh',
            this.options.sessionId,
            String(turn.number),
            'tool',
            pending.callId,
          ]),
          parentSpanId: turn.steps.get(pending.step)?.chatSpanId ?? turn.rootSpanId,
          name: `execute_tool ${pending.name}`,
          kind: 'CLIENT',
          startMs: pending.startMs,
          endMs,
          status: 'ERROR',
          attributes: {
            'gen_ai.operation.name': 'execute_tool',
            'gen_ai.conversation.id': this.options.sessionId,
            'gen_ai.tool.name': pending.name,
            'provon.dsh.turn': turn.number,
            'provon.dsh.step': pending.step,
            'error.type': 'tool_result_missing',
          },
          conversationId: this.options.sessionId,
          resourceAttributes: this.options.resourceAttributes(),
        }),
      );
    }
    turn.tools.clear();

    const root = makeSpan({
      traceId: turn.traceId,
      spanId: turn.rootSpanId,
      name: 'deepseek-harness turn',
      kind: 'INTERNAL',
      startMs: turn.startMs,
      endMs,
      status,
      attributes,
      conversationId: this.options.sessionId,
      resourceAttributes: this.options.resourceAttributes(),
    });

    this.turns.delete(turn.number);
    if (this.currentTurn === turn.number) this.currentTurn = undefined;
    this.options.sink([root, ...turn.spans]);
    this.options.onTrace?.(turn.traceId);
  }
}
