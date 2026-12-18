import type { AttributeValue, OTelSpan, SpanEvent, SpanStatusCode } from '@provon/telemetry-schema';
import type { SessionEvent } from './dsh-types.js';
import {
  argumentsText,
  asRecord,
  errorMessage,
  exitCodeFromText,
  numberField,
  reasoningFromContent,
  recordField,
  stringField,
  textFromContent,
  truncate,
  truncateJson,
  usageAttributes,
} from './content.js';
import {
  applyGuardDecision,
  guardAttributes,
  guardEvents,
  type GuardDecisionRecord,
} from './guard-record.js';
import { spanIdFor, traceIdFor } from './ids.js';
import { makeSpan } from './otel.js';
import { dshItemId, dshRecordBase } from './record-identity.js';

type TraceContent = 'full' | 'summary';

export interface SubagentCatalogEntry {
  id: string;
  name?: string;
  label?: string;
}

export interface SessionTraceOptions {
  sessionId: string;
  /** Conversation the run belongs to; subagent sessions reuse the parent session id. */
  conversationId?: string;
  content: TraceContent;
  resourceAttributes(): Record<string, AttributeValue>;
  sink(spans: readonly OTelSpan[]): void;
  onTrace?(traceId: string): void;
  onError?(error: unknown): void;
  /** Participant identity for every span in this session. */
  agent?(): { id: string; name: string };
  /** Current working directory of the session. */
  cwd?(): string | undefined;
  /** Declare how the run closes; subagent roots leave this unset. */
  completionContract?: boolean;
  onSubagentCatalog?(child: SubagentCatalogEntry): void;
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
  cwd?: string;
  /** Canonical guard delta id for the tool/call event. */
  callItemId: string;
}

interface GuardTask {
  toolName: string;
  task: Promise<GuardDecisionRecord>;
  record?: GuardDecisionRecord;
}

interface ApprovalRecord {
  reason?: string;
  outcome?: string;
}

interface JobRecord {
  id: string;
  kind?: string;
  status?: string;
  detail?: string;
  exitCode?: number;
}

interface TurnPosture {
  permission?: string;
  sandbox?: string;
  approval?: string;
}

class TurnTrace {
  readonly steps = new Map<number, StepState>();
  readonly tools = new Map<string, PendingTool>();
  readonly guards = new Map<string, GuardTask>();
  readonly approvals = new Map<string, ApprovalRecord>();
  readonly jobs = new Map<string, JobRecord>();
  readonly spans: OTelSpan[] = [];
  readonly traceId: string;
  readonly rootSpanId: string;
  readonly userMessages: string[] = [];
  /** Canonical ids of the direct user message records in this turn. */
  readonly userRecordIds: string[] = [];
  cwd?: string;
  posture: TurnPosture = {};
  model?: string;
  provider?: string;
  maxTokens?: number;
  contextWindow?: number;
  gatewayUsagePending = false;
  finishing = false;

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
 * `execute_tool` span per completed call. Guard decisions, approvals and
 * background jobs are attached to the tool span they govern, so a conversation
 * keeps exactly one root per turn.
 */
export class SessionTrace {
  private readonly turns = new Map<number, TurnTrace>();
  private readonly pendingEmits = new Set<Promise<void>>();
  private readonly callByApprovalId = new Map<string, string>();
  private readonly callByJobId = new Map<string, string>();
  /** Shape-changing events (splice/compaction) that arrive before turn/start. */
  private readonly pendingLifecycle: SessionEvent[] = [];
  private currentTurn: number | undefined;
  private posture: TurnPosture = {};
  private systemInstruction: string | undefined;
  private disposed = false;

  constructor(private readonly options: SessionTraceOptions) {}

  handle(event: SessionEvent): void {
    if (this.disposed) return;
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
      case 'system/message':
        this.systemMessage(event);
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
      case 'permission/preset':
        this.setPosture('permission', stringField(event.data, 'preset'));
        break;
      case 'sandbox/mode':
        this.setPosture('sandbox', stringField(event.data, 'mode'));
        break;
      case 'approval/policy':
        this.setPosture('approval', stringField(event.data, 'policy'));
        break;
      case 'approval/asked':
        this.approvalAsked(event);
        break;
      case 'approval/decided':
        this.approvalDecided(event);
        break;
      case 'job/registered':
        this.jobRegistered(event);
        break;
      case 'job/settled':
        this.jobSettled(event);
        break;
      case 'working-directory/change':
        this.workingDirectory(event);
        break;
      case 'subagent/catalog':
        this.subagentCatalog(event);
        break;
      case 'agent/inbox/spliced':
        // Message insertion/removal (including deletions) in the model inbox.
        this.recordLifecycle(event);
        break;
      case 'request/context':
        this.requestContext(event);
        break;
      default:
        // Compaction events vary by host version (`agent/inbox/compacted`,
        // `session/compact`, ...); keep every compaction-shaped record.
        if (/compact/i.test(event.type)) this.recordLifecycle(event);
        break;
    }
  }

  /** Record a guard evaluation that belongs to the active turn. */
  recordGuard(callId: string, toolName: string, task: Promise<GuardDecisionRecord>): boolean {
    if (this.disposed || this.currentTurn === undefined) return false;
    const turn = this.turns.get(this.currentTurn);
    if (!turn) return false;
    turn.guards.set(callId, { toolName, task });
    return true;
  }

  /** The active turn's trace boundary, if a turn is open. */
  activeTurnTrace(): { traceId: string; parentSpanId: string } | null {
    if (this.disposed || this.currentTurn === undefined) return null;
    const turn = this.turns.get(this.currentTurn);
    return turn ? { traceId: turn.traceId, parentSpanId: turn.rootSpanId } : null;
  }

  /** A model request through the Provon Gateway records usage on the Gateway trace. */
  noteGatewayModelCall(): void {
    if (this.currentTurn === undefined) return;
    const turn = this.turns.get(this.currentTurn);
    if (turn) turn.gatewayUsagePending = true;
  }

  /** Close any open turns as interrupted when the session leaves the registry. */
  async dispose(now: number): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await Promise.allSettled([...this.pendingEmits]);
    const turns = [...this.turns.values()];
    this.turns.clear();
    this.currentTurn = undefined;
    await Promise.all(
      turns.map((turn) =>
        this.emitTurn(turn, now, { kind: 'interrupted' }).catch((error) =>
          this.options.onError?.(error),
        ),
      ),
    );
  }

  private turnFor(turnNumber: number | undefined, time: number): TurnTrace {
    const number = turnNumber ?? 0;
    const existing = this.turns.get(number);
    if (existing) return existing;
    const created = new TurnTrace(number, time, this.options.sessionId);
    created.cwd = this.options.cwd?.();
    created.posture = { ...this.posture };
    // Lifecycle events (e.g. inbox splice) can be committed before turn/start;
    // attach them to the turn they precede so nothing is dropped.
    for (const event of this.pendingLifecycle) {
      created.spans.push(this.lifecycleSpan(event, created));
    }
    this.pendingLifecycle.length = 0;
    this.turns.set(number, created);
    return created;
  }

  private requestContext(event: SessionEvent): void {
    const contextWindow = numberField(event.data, 'contextWindow');
    if (contextWindow === undefined || this.currentTurn === undefined) return;
    const turn = this.turns.get(this.currentTurn);
    if (turn) turn.contextWindow = contextWindow;
  }

  /** Attach a shape-changing event to the active turn, buffering pre-turn ones. */
  private recordLifecycle(event: SessionEvent): void {
    if (this.disposed) return;
    const turn = this.currentTurn !== undefined ? this.turns.get(this.currentTurn) : undefined;
    if (turn) turn.spans.push(this.lifecycleSpan(event, turn));
    else this.pendingLifecycle.push(event);
  }

  private lifecycleSpan(event: SessionEvent, turn: TurnTrace): OTelSpan {
    const data = asRecord(event.data) ?? {};
    const isSplice = event.type === 'agent/inbox/spliced';
    const lifecycleType = isSplice
      ? 'message_splice'
      : /compact/i.test(event.type)
        ? 'context_compaction'
        : 'lifecycle_record';
    const attributes: Record<string, AttributeValue> = {
      ...this.baseAttributes(),
      'gen_ai.operation.name': 'session_lifecycle',
      'provon.lifecycle.type': lifecycleType,
      'provon.lifecycle.event': event.type,
      'provon.dsh.turn': turn.number,
      'provon.dsh.seq': event.seq,
      'provon.record.id': dshRecordBase(this.options.sessionId, event),
      'provon.record.item_id': dshItemId(this.options.sessionId, event, 'lifecycle'),
    };

    if (isSplice) {
      const target = stringField(data, 'target');
      if (target) attributes['provon.lifecycle.target'] = target;
      const start = numberField(data, 'start');
      if (start !== undefined) attributes['provon.lifecycle.start'] = start;
      const removedCount = numberField(data, 'removedCount');
      if (removedCount !== undefined) attributes['provon.lifecycle.removed_count'] = removedCount;
      const inserted = Array.isArray(data.inserted) ? data.inserted : [];
      attributes['provon.lifecycle.inserted_count'] = inserted.length;
    }

    // Summary mode keeps structural facts but omits message content.
    if (this.options.content === 'full') {
      attributes['provon.transcript.record'] = truncateJson(JSON.stringify(data));
    } else {
      attributes['provon.content.redacted'] = true;
    }

    const name =
      lifecycleType === 'message_splice'
        ? 'message splice'
        : lifecycleType === 'context_compaction'
          ? 'context compaction'
          : 'lifecycle event';

    return makeSpan({
      traceId: turn.traceId,
      spanId: spanIdFor([
        'dsh',
        this.options.sessionId,
        String(turn.number),
        'lifecycle',
        String(event.seq),
        event.type,
      ]),
      parentSpanId: turn.rootSpanId,
      name,
      kind: 'INTERNAL',
      startMs: event.time,
      endMs: event.time,
      status: 'OK',
      attributes,
      conversationId: this.conversationId(),
      resourceAttributes: this.options.resourceAttributes(),
    });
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
    const maxTokens = numberField(config, 'maxTokens');
    if (provider) turn.provider = provider;
    if (model) turn.model = model;
    if (maxTokens !== undefined) turn.maxTokens = maxTokens;
  }

  private systemMessage(event: SessionEvent): void {
    const message = recordField(event.data, 'message');
    const text = textFromContent(message?.content);
    if (text) this.systemInstruction = truncate(text);
  }

  private userMessage(event: SessionEvent): void {
    const data = asRecord(event.data);
    if (!data) return;
    // dsh also emits synthetic user-role context (AGENTS.md, skill catalogs,
    // runtime notices). Only the human prompt defines the run's goal.
    if (stringField(asRecord(data.source), 'kind') !== 'user') return;
    if (data.role !== undefined && data.role !== 'user') return;
    if (this.currentTurn === undefined) return;
    const turn = this.turns.get(this.currentTurn);
    if (!turn) return;
    turn.rememberUserText(textFromContent(data.content));
    turn.userRecordIds.push(dshItemId(this.options.sessionId, event, 'message'));
  }

  private assistantMessage(event: SessionEvent): void {
    const turn = this.turnFor(this.turnNumber(event), event.time);
    const stepNumber = numberField(event.data, 'step') ?? 0;
    const step = turn.ensureStep(stepNumber, event.time);
    const spanId =
      step.chatSpanId ??
      spanIdFor(['dsh', this.options.sessionId, String(turn.number), 'chat', String(stepNumber)]);
    step.chatSpanId = spanId;

    const data = asRecord(event.data);
    const message = recordField(event.data, 'message');
    const output = textFromContent(message?.content);
    const reasoning = reasoningFromContent(message?.content);
    const interrupted = data?.interrupted === true;
    const gatewayUsage = turn.gatewayUsagePending;
    turn.gatewayUsagePending = false;
    const attributes: Record<string, AttributeValue> = {
      ...this.baseAttributes(),
      'gen_ai.operation.name': 'chat',
      'provon.dsh.turn': turn.number,
      'provon.dsh.step': stepNumber,
      // Same canonical id the guard ConversationWindow assigns this entry.
      'provon.record.id': dshRecordBase(this.options.sessionId, event),
      'provon.record.item_id': dshItemId(this.options.sessionId, event, 'message'),
      ...(gatewayUsage ? { 'provon.usage.external': 'gateway' } : usageAttributes(data?.usage)),
    };
    if (turn.provider) attributes['gen_ai.provider.name'] = turn.provider;
    if (turn.model) {
      attributes['gen_ai.request.model'] = turn.model;
      attributes['gen_ai.response.model'] = turn.model;
    }
    if (turn.cwd) attributes['provon.cwd'] = turn.cwd;
    if (this.options.content === 'full') {
      if (output) {
        attributes['gen_ai.output.messages'] = [{ role: 'assistant', content: truncate(output) }];
      }
      if (reasoning) attributes['provon.dsh.reasoning'] = truncate(reasoning);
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
        conversationId: this.conversationId(),
        resourceAttributes: this.options.resourceAttributes(),
      }),
    );
  }

  private assistantAttempt(event: SessionEvent): void {
    const turn = this.turnFor(this.turnNumber(event), event.time);
    const stepNumber = numberField(event.data, 'step') ?? 0;
    const step = turn.ensureStep(stepNumber, event.time);
    const gatewayUsage = turn.gatewayUsagePending;
    turn.gatewayUsagePending = false;
    const attributes: Record<string, AttributeValue> = {
      ...this.baseAttributes(),
      'gen_ai.operation.name': 'chat',
      'provon.dsh.turn': turn.number,
      'provon.dsh.step': stepNumber,
      'provon.dsh.attempt.failed': true,
      'error.type': 'attempt_failed',
      ...(gatewayUsage ? { 'provon.usage.external': 'gateway' } : {}),
    };
    if (turn.provider) attributes['gen_ai.provider.name'] = turn.provider;
    if (turn.model) attributes['gen_ai.request.model'] = turn.model;
    if (turn.cwd) attributes['provon.cwd'] = turn.cwd;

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
        conversationId: this.conversationId(),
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
      cwd: turn.cwd,
      callItemId: dshItemId(this.options.sessionId, event, 'tool-call'),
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
    let exitCode: number | undefined;
    if (!(message?.isError === true || failure) && pending?.name.toLowerCase() === 'bash') {
      exitCode = exitCodeFromText(resultText);
    }
    const isError =
      message?.isError === true || Boolean(failure) || (exitCode !== undefined && exitCode !== 0);

    const attributes: Record<string, AttributeValue> = {
      ...this.baseAttributes(),
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': pending?.name ?? 'unknown',
      'gen_ai.tool.call.id': callId,
      'provon.dsh.turn': turn.number,
      'provon.dsh.step': stepNumber,
      // The result event id matches the guard tool_output entry; the paired
      // call event id is retained so the tool_call entry is also reachable.
      'provon.record.id': dshRecordBase(this.options.sessionId, event),
      'provon.record.item_id': dshItemId(this.options.sessionId, event, 'tool-result'),
      ...(pending?.callItemId ? { 'provon.record.call_item_id': pending.callItemId } : {}),
    };
    if (pending?.cwd ?? turn.cwd) attributes['provon.cwd'] = (pending?.cwd ?? turn.cwd)!;
    if (this.options.content === 'full') {
      attributes['gen_ai.tool.call.arguments'] = truncateJson(pending?.arguments ?? '');
      attributes['gen_ai.tool.call.result'] = truncate(resultText);
    } else {
      attributes['provon.content.redacted'] = true;
    }
    if (exitCode !== undefined) attributes['provon.tool.exit_code'] = exitCode;
    if (isError) {
      attributes['error.type'] =
        stringField(failure, 'code') ??
        (exitCode !== undefined && exitCode !== 0 ? 'tool_exit_code' : 'tool_error');
      if (this.options.content === 'full') {
        const reason = stringField(failure, 'reason') ?? resultText;
        if (reason) attributes['error.message'] = truncate(reason);
      }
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
        conversationId: this.conversationId(),
        resourceAttributes: this.options.resourceAttributes(),
      }),
    );
    if (pending) turn.tools.delete(callId);
  }

  private finishTurn(event: SessionEvent): void {
    const number = this.turnNumber(event);
    const turn = this.turns.get(number);
    if (!turn || turn.finishing) return;
    turn.finishing = true;
    this.turns.delete(number);
    if (this.currentTurn === number) this.currentTurn = undefined;
    const reason = recordField(event.data, 'reason');
    this.startEmit(turn, event.time, {
      kind: stringField(reason, 'kind') ?? 'completed',
      error: recordField(reason, 'error'),
      abortReason: recordField(reason, 'reason'),
    });
  }

  private startEmit(
    turn: TurnTrace,
    endMs: number,
    reason: {
      kind: string;
      error?: Record<string, unknown>;
      abortReason?: Record<string, unknown>;
    },
  ): void {
    const promise = this.emitTurn(turn, endMs, reason)
      .catch((error) => this.options.onError?.(error))
      .finally(() => {
        this.pendingEmits.delete(promise);
      });
    this.pendingEmits.add(promise);
  }

  private async emitTurn(
    turn: TurnTrace,
    endMs: number,
    reason: {
      kind: string;
      error?: Record<string, unknown>;
      abortReason?: Record<string, unknown>;
    },
  ): Promise<void> {
    await this.settleGuards(turn);
    for (const pending of [...turn.tools.values()]) {
      turn.spans.push(this.missingToolSpan(turn, pending, endMs));
    }
    turn.tools.clear();

    const toolSpans = new Map<string, OTelSpan>();
    for (const span of turn.spans) {
      const callId = span.attributes['gen_ai.tool.call.id'];
      if (typeof callId === 'string') toolSpans.set(callId, span);
    }

    const rootEvents: SpanEvent[] = [];
    for (const [callId, guard] of turn.guards) {
      const record = guard.record;
      if (!record) continue;
      const span = toolSpans.get(callId);
      if (span) {
        applyGuardDecision(span, record);
        continue;
      }
      rootEvents.push({
        name: 'provon.guard.decision',
        time_ms: record.at,
        attributes: { ...guardAttributes(record), 'provon.tool.name': guard.toolName },
      });
      rootEvents.push(...guardEvents(record));
    }
    for (const [callId, approval] of turn.approvals) {
      const span = toolSpans.get(callId);
      if (span) applyApproval(span, approval, this.options.content);
    }
    for (const [callId, job] of turn.jobs) {
      const span = toolSpans.get(callId);
      if (span) applyJob(span, job, this.options.content);
    }

    const root = this.rootSpan(turn, endMs, reason, rootEvents);
    // A subagent catalog can arrive after its first spans; stamp the final
    // participant identity on the whole trace so every span agrees.
    const identity = this.baseAttributes();
    for (const span of turn.spans) Object.assign(span.attributes, identity);
    Object.assign(root.attributes, identity);
    this.options.sink([root, ...turn.spans]);
    this.options.onTrace?.(turn.traceId);
  }

  private async settleGuards(turn: TurnTrace): Promise<void> {
    await Promise.all(
      [...turn.guards.values()].map(async (guard) => {
        try {
          guard.record = await guard.task;
        } catch (error) {
          guard.record = {
            at: Date.now(),
            startedAt: 0,
            decision: 'error',
            mode: null,
            matched: false,
            wouldBlock: false,
            wouldAsk: false,
            rule: null,
            reason: errorMessage(error),
            failed: true,
            authorization: false,
            payloadTooLarge: false,
            cwd: turn.cwd ?? '',
          };
        }
      }),
    );
  }

  private missingToolSpan(turn: TurnTrace, pending: PendingTool, endMs: number): OTelSpan {
    const attributes: Record<string, AttributeValue> = {
      ...this.baseAttributes(),
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': pending.name,
      'gen_ai.tool.call.id': pending.callId,
      'provon.dsh.turn': turn.number,
      'provon.dsh.step': pending.step,
      'error.type': 'tool_result_missing',
    };
    if (pending.cwd ?? turn.cwd) attributes['provon.cwd'] = (pending.cwd ?? turn.cwd)!;
    return makeSpan({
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
      attributes,
      conversationId: this.conversationId(),
      resourceAttributes: this.options.resourceAttributes(),
    });
  }

  private rootSpan(
    turn: TurnTrace,
    endMs: number,
    reason: {
      kind: string;
      error?: Record<string, unknown>;
      abortReason?: Record<string, unknown>;
    },
    events: SpanEvent[],
  ): OTelSpan {
    const status: SpanStatusCode =
      reason.kind === 'completed' || reason.kind === 'max-tokens' ? 'OK' : 'ERROR';
    const attributes: Record<string, AttributeValue> = {
      ...this.baseAttributes(),
      'gen_ai.operation.name': 'invoke_agent',
      'provon.dsh.turn': turn.number,
      'provon.dsh.turn.end_reason': reason.kind,
    };
    // User messages have no dedicated span; their canonical guard entry ids are
    // carried on the turn root so they remain joinable to the eval delta.
    if (turn.userRecordIds.length > 0) {
      attributes['provon.record.item_ids'] = turn.userRecordIds;
    }
    if (this.options.completionContract !== false) {
      attributes['provon.conversation.completion_contract'] = 'either';
    }
    if (turn.provider) attributes['gen_ai.provider.name'] = turn.provider;
    if (turn.model) {
      attributes['gen_ai.request.model'] = turn.model;
      attributes['gen_ai.response.model'] = turn.model;
    }
    if (turn.maxTokens !== undefined) attributes['gen_ai.request.max_tokens'] = turn.maxTokens;
    if (turn.contextWindow !== undefined) {
      attributes['provon.context.window'] = turn.contextWindow;
    }
    if (turn.cwd) attributes['provon.cwd'] = turn.cwd;
    if (turn.posture.permission) attributes['provon.permission.preset'] = turn.posture.permission;
    if (turn.posture.sandbox) attributes['provon.sandbox.mode'] = turn.posture.sandbox;
    if (turn.posture.approval) attributes['provon.approval.policy'] = turn.posture.approval;

    if (this.options.content === 'full') {
      if (this.systemInstruction) {
        attributes['gen_ai.system_instructions'] = truncate(this.systemInstruction);
      }
      const input = turn.userMessages.join('\n');
      if (input) {
        attributes['gen_ai.input.messages'] = [{ role: 'user', content: truncate(input) }];
      }
    } else {
      attributes['provon.content.redacted'] = true;
    }
    if (reason.kind === 'max-tokens') {
      attributes['gen_ai.response.finish_reasons'] = ['max-tokens'];
    }
    if (reason.kind === 'error') {
      attributes['error.type'] = stringField(reason.error, 'code') ?? 'error';
      if (this.options.content === 'full') {
        const message = stringField(reason.error, 'message');
        if (message) attributes['error.message'] = truncate(message);
      }
    }
    if (reason.kind === 'aborted') {
      attributes['error.type'] = 'aborted';
      attributes['error.message'] = stringField(reason.abortReason, 'kind') ?? 'aborted';
    }
    if (reason.kind === 'blocked') attributes['error.type'] = 'blocked';
    if (reason.kind === 'interrupted') attributes['error.type'] = 'interrupted';
    if (reason.kind === 'forked') attributes['error.type'] = 'forked';

    return makeSpan({
      traceId: turn.traceId,
      spanId: turn.rootSpanId,
      name: 'deepseek-harness turn',
      kind: 'INTERNAL',
      startMs: turn.startMs,
      endMs,
      status,
      attributes,
      conversationId: this.conversationId(),
      resourceAttributes: this.options.resourceAttributes(),
      events,
    });
  }

  private setPosture(kind: keyof TurnPosture, value: string | undefined): void {
    if (!value) return;
    this.posture = { ...this.posture, [kind]: value };
    if (this.currentTurn === undefined) return;
    const turn = this.turns.get(this.currentTurn);
    if (turn) turn.posture = { ...this.posture };
  }

  private workingDirectory(event: SessionEvent): void {
    const cwd = stringField(event.data, 'cwd');
    if (!cwd) return;
    if (this.currentTurn === undefined) return;
    const turn = this.turns.get(this.currentTurn);
    if (turn) turn.cwd = cwd;
  }

  private subagentCatalog(event: SessionEvent): void {
    const id = stringField(event.data, 'childId');
    if (!id) return;
    this.options.onSubagentCatalog?.({
      id,
      name: stringField(event.data, 'name'),
      label: stringField(event.data, 'label'),
    });
  }

  private approvalAsked(event: SessionEvent): void {
    const id = stringField(event.data, 'id');
    if (!id) return;
    const callId = stringField(event.data, 'callId');
    if (!callId) return;
    this.callByApprovalId.set(id, callId);
    if (this.currentTurn === undefined) return;
    const turn = this.turns.get(this.currentTurn);
    if (!turn) return;
    const record = turn.approvals.get(callId) ?? {};
    record.reason = stringField(event.data, 'reason');
    turn.approvals.set(callId, record);
  }

  private approvalDecided(event: SessionEvent): void {
    const id = stringField(event.data, 'id');
    const outcome = stringField(event.data, 'outcome');
    if (!id || !outcome) return;
    const callId = this.callByApprovalId.get(id);
    this.callByApprovalId.delete(id);
    if (!callId || this.currentTurn === undefined) return;
    const turn = this.turns.get(this.currentTurn);
    if (!turn) return;
    const record = turn.approvals.get(callId) ?? {};
    record.outcome = outcome;
    turn.approvals.set(callId, record);
  }

  private jobRegistered(event: SessionEvent): void {
    const jobId = stringField(event.data, 'jobId');
    const callId = stringField(recordField(event.data, 'toolCall'), 'callId');
    if (!jobId || !callId) return;
    this.callByJobId.set(jobId, callId);
    if (this.currentTurn === undefined) return;
    const turn = this.turns.get(this.currentTurn);
    if (!turn) return;
    const job = turn.jobs.get(callId) ?? { id: jobId };
    job.kind = stringField(event.data, 'kind');
    turn.jobs.set(callId, job);
  }

  private jobSettled(event: SessionEvent): void {
    const jobId = stringField(event.data, 'jobId');
    if (!jobId) return;
    const callId =
      this.callByJobId.get(jobId) ?? stringField(recordField(event.data, 'toolCall'), 'callId');
    if (!callId) return;
    this.callByJobId.delete(jobId);
    if (this.currentTurn === undefined) return;
    const turn = this.turns.get(this.currentTurn);
    if (!turn) return;
    const job = turn.jobs.get(callId) ?? { id: jobId };
    job.status = stringField(event.data, 'status');
    job.detail = stringField(event.data, 'detail');
    const exitCode = job.detail ? exitCodeFromText(job.detail) : undefined;
    if (exitCode !== undefined) job.exitCode = exitCode;
    turn.jobs.set(callId, job);
  }

  private baseAttributes(): Record<string, AttributeValue> {
    const agent = this.options.agent?.() ?? DEFAULT_AGENT;
    return {
      'gen_ai.conversation.id': this.conversationId(),
      'gen_ai.agent.id': agent.id,
      'gen_ai.agent.name': agent.name,
    };
  }

  private conversationId(): string {
    return this.options.conversationId ?? this.options.sessionId;
  }
}

function applyApproval(span: OTelSpan, approval: ApprovalRecord, content: TraceContent): void {
  span.attributes['provon.approval.asked'] = true;
  if (approval.outcome) span.attributes['provon.approval.outcome'] = approval.outcome;
  if (content === 'full' && approval.reason) {
    span.attributes['provon.approval.reason'] = truncate(approval.reason, 400);
  }
  if (
    approval.outcome === 'rejected' ||
    approval.outcome === 'cancelled' ||
    approval.outcome === 'unavailable'
  ) {
    markToolError(span, 'approval_not_granted');
  }
}

function applyJob(span: OTelSpan, job: JobRecord, content: TraceContent): void {
  span.attributes['provon.job.id'] = job.id;
  if (job.kind) span.attributes['provon.job.kind'] = job.kind;
  if (job.status) span.attributes['provon.job.status'] = job.status;
  if (job.exitCode !== undefined) span.attributes['provon.job.exit_code'] = job.exitCode;
  if (content === 'full' && job.detail) {
    span.attributes['provon.job.detail'] = truncate(job.detail, 400);
  }
  if (job.exitCode !== undefined && job.exitCode !== 0) {
    markToolError(span, 'tool_exit_code');
  } else if (job.status && job.status !== 'completed') {
    markToolError(span, 'job_not_completed');
  }
}

function markToolError(span: OTelSpan, type: string): void {
  span.status = 'ERROR';
  if (!span.attributes['error.type']) span.attributes['error.type'] = type;
}

const DEFAULT_AGENT = { id: 'deepseek-harness', name: 'DeepSeek Harness' };
