import { genAISemanticsFromAttributes, type OTelSpan } from '@provon/telemetry-schema';
import type {
  ConversationCompletionMode,
  ConversationFeedbackEvidence,
  ConversationFeedbackVerdict,
  ConversationGenAiSemantics,
  ConversationGoalEvidence,
  ConversationMessageRole,
  ConversationTerminalEvidence,
  ConversationTrajectoryCoverage,
  ConversationTrajectoryEvent,
  ConversationTrajectoryEventKind,
  ConversationTrajectoryEventStatus,
  ConversationTrajectoryEvidence,
  ConversationTrajectorySourceRef,
} from './trajectory.js';

/**
 * The single machine-readable channel by which a runtime declares this run's
 * completion mode on the authoritative conversation ROOT span.
 *
 * Value is one of `final-message` | `structured-terminal` | `either`; anything
 * else (or the attribute being absent) collapses the contract to `unknown`. The
 * mode is NEVER inferred from the root span's status or from whether a final
 * assistant message happened to be observed.
 */
const COMPLETION_MODE_ATTRIBUTE = 'provon.conversation.completion_contract';

/** Validate the declared contract attribute; illegal/missing => `unknown`. */
function parseCompletionModeAttribute(value: unknown): ConversationCompletionMode {
  return value === 'final-message' || value === 'structured-terminal' || value === 'either'
    ? value
    : 'unknown';
}

/**
 * Storage-neutral input for trajectory projection. Warehouse readers can provide
 * sampled records with their original sequence and total count, while callers
 * holding complete spans use {@link conversationTrajectoriesFromSpans}.
 */
export interface ConversationTrajectoryRecord {
  conversation_id: string | null;
  user_id?: string | null;
  trace_id: string | null;
  span_id: string | null;
  parent_span_id: string | null;
  step_index: number | string | null;
  kind: string | null;
  title: string | null;
  status: string | null;
  is_error: boolean | number | string | null;
  started_at: number | string | null;
  finished_at: number | string | null;
  latency_ms: number | string | null;
  operation_name: string | null;
  agent_id: string | null;
  agent_name: string | null;
  workflow_name: string | null;
  model: string | null;
  tool_name: string | null;
  data_source_id: string | null;
  input_preview: string | null;
  output_preview: string | null;
  raw_span_json: string | null;
  input_tokens: number | string | null;
  output_tokens: number | string | null;
  cost_usd: number | string | null;
  total_steps: number | string | null;
}

export function conversationTrajectoriesFromSpans(
  spans: readonly OTelSpan[],
): ConversationTrajectoryEvidence[] {
  const grouped = new Map<string, OTelSpan[]>();
  for (const span of spans) {
    const conversationId = conversationIdForSpan(span);
    grouped.set(conversationId, [...(grouped.get(conversationId) ?? []), span]);
  }

  const records: ConversationTrajectoryRecord[] = [];
  for (const [conversationId, conversationSpans] of grouped) {
    const ordered = [...conversationSpans].sort(compareSpans);
    for (const [index, span] of ordered.entries()) {
      records.push(recordFromSpan(span, conversationId, index, ordered.length));
    }
  }
  return conversationTrajectoriesFromRecords(records);
}

export function conversationTrajectoriesFromRecords(
  rows: readonly ConversationTrajectoryRecord[],
): ConversationTrajectoryEvidence[] {
  const byConversation = new Map<
    string,
    {
      events: ConversationTrajectoryEvent[];
      traceIds: Set<string>;
      totalSpanEvents: number;
      totalCostUsd: number;
      inputTokens: number;
      outputTokens: number;
      feedback: ConversationFeedbackEvidence[];
    }
  >();

  for (const row of rows) {
    const conversationId = text(row.conversation_id);
    const traceId = text(row.trace_id);
    const spanId = text(row.span_id);
    if (!conversationId || !traceId || !spanId) continue;
    const entry = byConversation.get(conversationId) ?? {
      events: [],
      traceIds: new Set<string>(),
      totalSpanEvents: 0,
      totalCostUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      feedback: [],
    };
    entry.traceIds.add(traceId);
    entry.totalSpanEvents = Math.max(entry.totalSpanEvents, integer(row.total_steps));
    entry.totalCostUsd += number(row.cost_usd);
    entry.inputTokens += integer(row.input_tokens);
    entry.outputTokens += integer(row.output_tokens);
    entry.events.push(...eventsFromRecord(row, { conversationId, traceId, spanId }));
    const feedback = feedbackFromRecord(row, { conversationId, traceId, spanId });
    if (feedback) entry.feedback.push(feedback);
    byConversation.set(conversationId, entry);
  }

  return [...byConversation.entries()].map(([conversationId, entry]) => {
    const events = dedupeSystemMessages(entry.events.sort(compareTrajectoryEvents));
    const spanKindEvents = events.filter((event) => event.kind === 'span');
    const sampledSpanSequences = [
      ...new Set(spanKindEvents.map((event) => event.sequence).filter((sequence) => sequence >= 0)),
    ].sort((a, b) => a - b);
    const totalSpanEvents = entry.totalSpanEvents || sampledSpanSequences.length;
    const coverage = trajectoryCoverage(sampledSpanSequences, totalSpanEvents, spanKindEvents);
    // Any sampling gap (not only a cut tail) means the authoritative terminal
    // event was not fully observed: aligned with diagnostics' omittedStepCount>0.
    const coverageIncomplete = coverage.omittedEventCount > 0;
    return {
      version: 'conversation-trajectory-v2',
      conversationId,
      traceIds: [...entry.traceIds].sort(),
      rootEventIds: events.filter((event) => event.parentId === null).map((event) => event.id),
      startedAt: events.find((event) => event.time.startMs !== null)?.time.startMs ?? 0,
      finishedAt: events.reduce<number | null>(
        (latest, event) =>
          event.time.endMs === null
            ? latest
            : latest === null
              ? event.time.endMs
              : Math.max(latest, event.time.endMs),
        null,
      ),
      events,
      goal: goalFromEvents(events),
      terminal: terminalFromEvents(events, coverageIncomplete),
      feedback: entry.feedback.sort(
        (left, right) => left.sequence - right.sequence || left.id.localeCompare(right.id),
      ),
      coverage,
      totals: {
        traceCount: entry.traceIds.size,
        totalCostUsd: entry.totalCostUsd,
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
      },
      metadata: {},
    };
  });
}

function recordFromSpan(
  span: OTelSpan,
  conversationId: string,
  index: number,
  totalSteps: number,
): ConversationTrajectoryRecord {
  const genAi = span.gen_ai;
  const inputPreview = firstText([
    messageTextForRole(genAi?.content.input_messages, 'user'),
    contentText(genAi?.content.system_instructions),
    jsonText(genAi?.tool.call_arguments),
    attributeText(span.attributes, ['gen_ai.prompt', 'input']),
  ]);
  const outputPreview = firstText([
    messageTextForRole(genAi?.content.output_messages, 'assistant'),
    jsonText(genAi?.tool.call_result),
    attributeText(span.attributes, ['gen_ai.completion', 'output']),
  ]);
  return {
    conversation_id: conversationId,
    user_id: span.user_id,
    trace_id: span.trace_id,
    span_id: span.span_id,
    parent_span_id: span.parent_span_id,
    step_index: index + 1,
    kind: trajectoryKindForSpan(span),
    title:
      genAi?.tool.name ??
      genAi?.agent.name ??
      genAi?.workflow.name ??
      genAi?.operation_name ??
      span.name,
    status: span.status,
    is_error: span.status === 'ERROR' || Boolean(genAi?.error_type),
    started_at: span.start_ms,
    finished_at: span.end_ms,
    latency_ms: span.end_ms >= span.start_ms ? span.end_ms - span.start_ms : null,
    operation_name: genAi?.operation_name ?? null,
    agent_id: genAi?.agent.id ?? null,
    agent_name: genAi?.agent.name ?? null,
    workflow_name: genAi?.workflow.name ?? null,
    model: genAi?.response.model ?? genAi?.request.model ?? null,
    tool_name: genAi?.tool.name ?? null,
    data_source_id: genAi?.retrieval.data_source_id ?? null,
    input_preview: inputPreview,
    output_preview: outputPreview,
    raw_span_json: safeStringify(span),
    input_tokens: genAi?.usage.input_tokens ?? null,
    output_tokens: genAi?.usage.output_tokens ?? null,
    cost_usd: genAi?.cost.total_cost_usd ?? null,
    total_steps: totalSteps,
  };
}

function feedbackFromRecord(
  row: ConversationTrajectoryRecord,
  ids: { conversationId: string; traceId: string; spanId: string },
): ConversationFeedbackEvidence | null {
  const span = parseJsonRecord(row.raw_span_json);
  const attributes = recordField(span, 'attributes');
  if (text(attributes?.['gen_ai.evaluation.name']) !== 'user_feedback') return null;

  const genAi = genAiFromSpanRecord(span);
  const feedbackConversationId =
    text(attributes?.['gen_ai.conversation.id']) ?? text(genAi?.conversation_id);
  if (feedbackConversationId !== ids.conversationId) return null;

  const verdict = feedbackVerdict(attributes?.['gen_ai.evaluation.score.label']);
  if (!verdict) return null;
  const parentSpanId = text(row.parent_span_id);
  return {
    id: `${ids.spanId}:feedback`,
    verdict,
    targetResponseId:
      text(attributes?.['gen_ai.response.id']) ?? text(recordField(genAi, 'response')?.id),
    comment: text(attributes?.['gen_ai.evaluation.explanation']),
    sequence: Math.max(0, integer(row.step_index) - 1),
    source: {
      kind: 'span',
      traceId: ids.traceId,
      spanId: ids.spanId,
      parentSpanId,
    },
    time: {
      startMs: nullableNumber(row.started_at),
      endMs: nullableNumber(row.finished_at),
    },
  };
}

function feedbackVerdict(value: unknown): ConversationFeedbackVerdict | null {
  const normalized = text(value)?.toLowerCase();
  return normalized === 'incorrect' || normalized === 'correct' ? normalized : null;
}

function eventsFromRecord(
  row: ConversationTrajectoryRecord,
  ids: { conversationId: string; traceId: string; spanId: string },
): ConversationTrajectoryEvent[] {
  const parentSpanId = text(row.parent_span_id);
  const sequence = Math.max(0, integer(row.step_index) - 1);
  const startedAt = nullableNumber(row.started_at);
  const finishedAt = nullableNumber(row.finished_at);
  const rawMessages = messageMetadataFromRawSpan(row.raw_span_json);
  const spanStatus = trajectoryEventStatus(row);
  const title = text(row.title) ?? ids.spanId;
  const toolName = normalizedToolName(row.tool_name);
  const agentId = text(row.agent_id);
  const agentName = text(row.agent_name);
  const workflowName = text(row.workflow_name);
  const genAi = genAiSemanticsFromRecord(row, { toolName, agentId, agentName, workflowName });
  // Warehouse previews are optional projections; raw OTel content remains the
  // authoritative source when a projection is absent. Never substitute input
  // for missing output: that would turn a requested action into executed proof.
  const inputPreview = firstText([
    text(row.input_preview),
    messageTextForRole(genAi.content.inputMessages, 'user'),
    contentText(genAi.content.systemInstructions),
    jsonText(genAi.tool.callArguments),
  ]);
  const outputPreview = firstText([
    text(row.output_preview),
    messageTextForRole(genAi.content.outputMessages, 'assistant'),
    jsonText(genAi.tool.callResult),
  ]);
  const source = {
    kind: 'span' as const,
    traceId: ids.traceId,
    spanId: ids.spanId,
    parentSpanId,
  };
  const userId = text(row.user_id);
  const baseMetadata = {
    conversationId: ids.conversationId,
    ...(userId ? { userId } : {}),
  };
  const systemInstruction = text(rawMessages.systemInstruction);
  const userMessage = text(rawMessages.userMessage);
  const assistantMessage = text(rawMessages.assistantMessage);
  const shouldFallbackMessages = text(row.kind) === 'reasoning' && !toolName;
  // The runtime's declared completion mode, iff stamped on this span's raw
  // OTel attributes. Only the conversation ROOT boundary reader consults it.
  const declaredMode = parseCompletionModeAttribute(
    recordField(parseJsonRecord(row.raw_span_json), 'attributes')?.[COMPLETION_MODE_ATTRIBUTE],
  );
  const events: ConversationTrajectoryEvent[] = [];

  if (systemInstruction) {
    events.push(
      baseTrajectoryEvent({
        id: `${ids.spanId}:message:system`,
        parentId: parentSpanId,
        sequence,
        kind: 'input_message',
        status: 'ok',
        title: 'system message',
        source: { ...source, kind: 'message' },
        role: 'system',
        text: systemInstruction,
        startedAt,
        finishedAt,
        genAi,
        metadata: { ...baseMetadata, messageSource: 'system_role_or_instructions' },
      }),
    );
  }

  if (userMessage || (shouldFallbackMessages && inputPreview)) {
    events.push(
      baseTrajectoryEvent({
        id: `${ids.spanId}:message:user`,
        parentId: parentSpanId,
        sequence,
        kind: 'input_message',
        status: 'ok',
        title: 'user message',
        source: { ...source, kind: 'message' },
        role: 'user',
        text: userMessage ?? inputPreview!,
        startedAt,
        finishedAt,
        genAi,
        metadata: { ...baseMetadata, messageSource: userMessage ? 'message_role' : 'preview' },
      }),
    );
  }

  events.push(
    baseTrajectoryEvent({
      id: ids.spanId,
      parentId: parentSpanId,
      sequence,
      kind: 'span',
      status: spanStatus,
      title,
      source,
      role: null,
      // A span node represents an executed step: its content is the step's
      // output. Input-side text is expressed by the separate message event
      // and must never be substituted for (missing) output, otherwise a
      // request that merely *asks* for verification looks like a step that
      // *performed* verification.
      text: outputPreview,
      startedAt,
      finishedAt,
      genAi,
      latencyMs: nullableNumber(row.latency_ms),
      metadata: {
        ...baseMetadata,
        ...(declaredMode === 'unknown' ? {} : { completionMode: declaredMode }),
      },
      inputPreview,
      outputPreview,
    }),
  );

  if (assistantMessage || (shouldFallbackMessages && outputPreview)) {
    events.push(
      baseTrajectoryEvent({
        id: `${ids.spanId}:message:assistant`,
        parentId: ids.spanId,
        sequence,
        kind: 'output_message',
        status: 'ok',
        title: 'assistant message',
        source: { ...source, kind: 'message' },
        role: 'assistant',
        text: assistantMessage ?? outputPreview!,
        startedAt,
        finishedAt,
        genAi,
        metadata: { ...baseMetadata, messageSource: assistantMessage ? 'message_role' : 'preview' },
      }),
    );
  }

  return events;
}

function baseTrajectoryEvent(input: {
  id: string;
  parentId: string | null;
  sequence: number;
  kind: ConversationTrajectoryEventKind;
  status: ConversationTrajectoryEventStatus;
  title: string;
  source: ConversationTrajectorySourceRef;
  role: ConversationMessageRole | null;
  text: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  inputPreview?: string | null;
  outputPreview?: string | null;
  latencyMs?: number | null;
  genAi: ConversationGenAiSemantics;
  metadata: Record<string, unknown>;
}): ConversationTrajectoryEvent {
  // Span nodes describe executed steps, so their blocks carry output only;
  // message nodes keep the output ?? input ?? text fallback.
  const preview =
    input.kind === 'span'
      ? (input.outputPreview ?? input.text)
      : (input.outputPreview ?? input.inputPreview ?? input.text);
  return {
    id: input.id,
    parentId: input.parentId,
    sequence: input.sequence,
    kind: input.kind,
    status: input.status,
    title: input.title,
    source: input.source,
    time: {
      startMs: input.startedAt,
      endMs: input.finishedAt,
    },
    genAi: input.genAi,
    mcp: null,
    content: {
      role: input.role,
      text: input.text,
      blocks: preview ? [{ type: 'text', content: preview }] : [],
    },
    metadata: {
      ...input.metadata,
      ...(input.latencyMs !== undefined ? { latencyMs: input.latencyMs } : {}),
    },
  };
}

function genAiSemanticsFromRecord(
  row: ConversationTrajectoryRecord,
  fallback: {
    toolName: string | null;
    agentId: string | null;
    agentName: string | null;
    workflowName: string | null;
  },
): ConversationGenAiSemantics {
  const genAi = genAiRecordFromRawSpan(row.raw_span_json);
  const request = recordField(genAi, 'request');
  const response = recordField(genAi, 'response');
  const usage = recordField(genAi, 'usage');
  const server = recordField(genAi, 'server');
  const embeddings = recordField(genAi, 'embeddings');
  const retrieval = recordField(genAi, 'retrieval');
  const tool = recordField(genAi, 'tool');
  const content = recordField(genAi, 'content');
  const agent = recordField(genAi, 'agent');
  const workflow = recordField(genAi, 'workflow');
  const model = text(row.model);
  return {
    spanType: genAiSpanType(text(genAi?.span_type) ?? text(row.kind)),
    operationName: text(genAi?.operation_name) ?? text(row.operation_name),
    providerName: text(genAi?.provider_name),
    errorType: text(genAi?.error_type),
    conversationId: text(genAi?.conversation_id) ?? text(row.conversation_id),
    outputType: text(genAi?.output_type),
    request: {
      choiceCount: nullableNumber(request?.choice_count),
      model: text(request?.model) ?? model,
      seed: nullableNumber(request?.seed),
      stream: nullableBoolean(request?.stream),
      frequencyPenalty: nullableNumber(request?.frequency_penalty),
      maxTokens: nullableNumber(request?.max_tokens),
      presencePenalty: nullableNumber(request?.presence_penalty),
      stopSequences: stringArray(request?.stop_sequences),
      temperature: nullableNumber(request?.temperature),
      topK: nullableNumber(request?.top_k),
      topP: nullableNumber(request?.top_p),
      encodingFormats: stringArray(request?.encoding_formats),
    },
    response: {
      finishReasons: stringArray(response?.finish_reasons),
      id: text(response?.id),
      model: text(response?.model) ?? model,
      timeToFirstChunk: nullableNumber(response?.time_to_first_chunk),
    },
    usage: {
      cacheCreationInputTokens: nullableNumber(usage?.cache_creation_input_tokens),
      cacheReadInputTokens: nullableNumber(usage?.cache_read_input_tokens),
      inputTokens: nullableNumber(usage?.input_tokens) ?? nullableNumber(row.input_tokens),
      outputTokens: nullableNumber(usage?.output_tokens) ?? nullableNumber(row.output_tokens),
      reasoningOutputTokens: nullableNumber(usage?.reasoning_output_tokens),
    },
    server: {
      address: text(server?.address),
      port: nullableNumber(server?.port),
    },
    embeddings: {
      dimensionCount: nullableNumber(embeddings?.dimension_count),
    },
    retrieval: {
      dataSourceId: text(retrieval?.data_source_id) ?? text(row.data_source_id),
      documents: retrieval?.documents ?? null,
      queryText: text(retrieval?.query_text),
    },
    tool: {
      name: text(tool?.name) ?? fallback.toolName,
      callId: text(tool?.call_id),
      description: text(tool?.description),
      type: text(tool?.type),
      callArguments: tool?.call_arguments ?? null,
      callResult: tool?.call_result ?? null,
    },
    content: {
      inputMessages: content?.input_messages ?? null,
      outputMessages: content?.output_messages ?? null,
      systemInstructions: content?.system_instructions ?? null,
      toolDefinitions: content?.tool_definitions ?? null,
    },
    agent: {
      id: text(agent?.id) ?? fallback.agentId,
      name: text(agent?.name) ?? fallback.agentName,
      version: text(agent?.version),
      description: text(agent?.description),
    },
    workflow: {
      name: text(workflow?.name) ?? fallback.workflowName,
    },
  };
}

function goalFromEvents(
  events: readonly ConversationTrajectoryEvent[],
): ConversationGoalEvidence | null {
  const userMessages = events.filter(
    (event) => event.kind === 'input_message' && event.content.role === 'user',
  );
  if (userMessages.length === 0) return null;
  const goalText = userMessages
    .map((event) => event.content.text)
    .filter((value): value is string => Boolean(value))
    .join('\n');
  return goalText.trim()
    ? { text: goalText, eventIds: userMessages.map((event) => event.id) }
    : null;
}

/**
 * Project the conversation terminal state as a pure fact-layer signal.
 *
 * `state` (`completed`/`failed`) is read ONLY from machine-recorded
 * OTel/MCP protocol fields on the authoritative conversation ROOT span
 * (parentId === null) — its span status (OK/ERROR) and the OTel `error.type`
 * attribute. Assistant prose is NEVER used to infer the terminal state.
 *
 * The completion mode is NEVER inferred:
 *  - It is read ONLY from the explicit `provon.conversation.completion_contract`
 *    attribute stamped on the authoritative root span. Absent or illegal =>
 *    `unknown`. A root span's mere existence/close sets `authoritativeRunEnded`
 *    but does NOT imply `structured-terminal` or `either`.
 *  - `authoritativeRunEnded` requires complete coverage AND a provable
 *    conversation root boundary. With multiple trace roots and none designated by
 *    the explicit attribute, we cannot prove which root bounds the whole
 *    conversation, so we stay conservative (`unknown`/false) rather than claiming
 *    an end from the last arbitrary root.
 *
 * Rules:
 *  - Any sampling gap blocks completed/failed: the authoritative terminal event
 *    was not fully observed. Treat as `unknown`, `authoritativeRunEnded` false.
 *  - No provable root boundary => `unknown`, treat as `unknown`,
 *    `authoritativeRunEnded` false. Sources that declare no completion protocol
 *    land here by construction and must abstain.
 *  - The fact layer NEVER publishes `no_terminal_answer`: "work happened but no
 *    confirmed answer" is a diagnostic judgement, not a raw fact, and collapses
 *    to `unknown`. It is NEVER upgraded by the diagnostics layer.
 */
function terminalFromEvents(
  events: readonly ConversationTrajectoryEvent[],
  coverageIncomplete: boolean,
): ConversationTerminalEvidence {
  const finalAnswerEvent = [...events]
    .reverse()
    .find(
      (event) =>
        event.kind === 'output_message' &&
        event.content.role === 'assistant' &&
        Boolean(event.content.text?.trim()),
    );
  const finalAnswer = finalAnswerEvent
    ? { text: finalAnswerEvent.content.text!, eventId: finalAnswerEvent.id }
    : null;

  // Any sampling gap: cannot authoritatively claim completion/failure, and no
  // completion mode is trustworthy — abstain.
  if (coverageIncomplete) {
    return {
      state: 'unknown',
      completionMode: 'unknown',
      authoritativeRunEnded: false,
      finalAnswer,
    };
  }

  const boundary = terminalRootBoundarySpan(events);
  // No provable root boundary: do not promote a child span's OK status, and
  // declare no completion protocol.
  if (!boundary) {
    return {
      state: 'unknown',
      completionMode: 'unknown',
      authoritativeRunEnded: false,
      finalAnswer,
    };
  }

  // A provable conversation root boundary closed with complete coverage: the run
  // ended authoritatively. The completion mode is whatever the runtime
  // explicitly declared on this boundary — never inferred from its status or
  // from the presence/absence of a final answer.
  const completionMode = boundary.declaredMode;
  if (boundaryHasMachineErrorSignal(boundary.span)) {
    return { state: 'failed', completionMode, authoritativeRunEnded: true, finalAnswer };
  }
  // A structured completion signal (root span OK) only counts as completed when
  // a terminal assistant answer was actually observed.
  if (boundary.span.status === 'ok' && finalAnswer) {
    return { state: 'completed', completionMode, authoritativeRunEnded: true, finalAnswer };
  }

  // Root boundary closed but no machine-recorded completion verdict:
  // `unknown`. The run still ended authoritatively, but the contract stays whatever
  // was (or was not) explicitly declared.
  return { state: 'unknown', completionMode, authoritativeRunEnded: true, finalAnswer };
}

/**
 * The provable conversation ROOT boundary. There is deliberately NO fallback to a
 * child span: a child span's OK status does not authoritatively terminate the
 * whole conversation.
 *
 * Multi-trace safety: a root span is only trusted as the whole-conversation
 * boundary when it is provably that boundary:
 *  - A root span that explicitly declares the completion mode attribute is the
 *    runtime-designated boundary — the latest such root wins.
 *  - With NO designated root, a single unambiguous root may stand in. With
 *    multiple trace roots and none designated, we cannot prove which one bounds
 *    the conversation, so we return null (conservative abstention) rather than
 *    claiming an end from the last arbitrary root.
 */
function terminalRootBoundarySpan(
  events: readonly ConversationTrajectoryEvent[],
): { span: ConversationTrajectoryEvent; declaredMode: ConversationCompletionMode } | null {
  const roots = events.filter((event) => event.kind === 'span' && event.parentId === null);
  if (roots.length === 0) return null;

  const stamped = roots.filter((event) => {
    const value = event.metadata.completionMode;
    return value === 'final-message' || value === 'structured-terminal' || value === 'either';
  });
  if (stamped.length > 0) {
    let latest = stamped[0]!;
    for (const candidate of stamped) {
      if (candidate.sequence >= latest.sequence) latest = candidate;
    }
    return {
      span: latest,
      declaredMode: latest.metadata.completionMode as ConversationCompletionMode,
    };
  }

  // No designated root: only a single, unambiguous root is provable.
  if (roots.length === 1) {
    return { span: roots[0]!, declaredMode: 'unknown' };
  }
  return null;
}

/**
 * Machine-recorded failure signals on the boundary span only:
 * OTel span status ERROR / error flag, or the OTel `error.type` attribute.
 * Assistant wording is deliberately excluded.
 */
function boundaryHasMachineErrorSignal(boundary: ConversationTrajectoryEvent): boolean {
  return boundary.status === 'error' || Boolean(boundary.genAi.errorType);
}

function trajectoryCoverage(
  sampledSpanSequences: readonly number[],
  totalSpanEvents: number,
  spanEvents: readonly ConversationTrajectoryEvent[],
): ConversationTrajectoryCoverage {
  const omittedSegments: ConversationTrajectoryCoverage['omittedSegments'] = [];
  let previous = -1;
  for (const sequence of sampledSpanSequences) {
    if (sequence > previous + 1) {
      omittedSegments.push({
        startSequence: previous + 1,
        endSequence: sequence - 1,
        eventCount: sequence - previous - 1,
      });
    }
    previous = sequence;
  }
  if (totalSpanEvents > previous + 1) {
    omittedSegments.push({
      startSequence: previous + 1,
      endSequence: totalSpanEvents - 1,
      eventCount: totalSpanEvents - previous - 1,
    });
  }
  const omitted = omittedSegments.filter((segment) => segment.eventCount > 0);

  // Map each sampled span event to its sequence so an omitted gap can be judged
  // by the span immediately before it.
  const spanBySequence = new Map<number, ConversationTrajectoryEvent>();
  for (const event of spanEvents) spanBySequence.set(event.sequence, event);

  let omittedFinalAnswer = false;
  let omittedError = false;
  let omittedToolResult = false;
  let omittedHandoff = false;
  let omittedMutation = false;
  let omittedVerification = false;

  for (const segment of omitted) {
    // A gap that reaches the declared end means the true terminal events were
    // not observed: the final answer, a terminal error and a final verification
    // could all have been dropped.
    if (segment.endSequence >= totalSpanEvents - 1) {
      omittedFinalAnswer = true;
      omittedError = true;
      omittedVerification = true;
    }
    // A gap opened right after a sampled tool call hides that tool's result
    // (and possibly a mutation it performed).
    const before = spanBySequence.get(segment.startSequence - 1) ?? null;
    if (before && spanIsToolCall(before)) {
      omittedToolResult = true;
      omittedMutation = true;
    }
    // A gap opened right after a sampled agent/invoke span hides a handoff or
    // the failure of that sub-agent.
    if (before && spanIsAgentInvocation(before)) {
      omittedHandoff = true;
      omittedError = true;
    }
  }

  return {
    sampledEventCount: sampledSpanSequences.length,
    totalEventCount: totalSpanEvents,
    omittedEventCount: Math.max(0, totalSpanEvents - sampledSpanSequences.length),
    omittedSegments: omitted,
    risk: {
      omittedFinalAnswer,
      omittedError,
      omittedToolResult,
      omittedHandoff,
      omittedMutation,
      omittedVerification,
    },
  };
}

function spanIsToolCall(event: ConversationTrajectoryEvent): boolean {
  return event.genAi.spanType === 'execute_tool' || Boolean(event.genAi.tool.name);
}

function spanIsAgentInvocation(event: ConversationTrajectoryEvent): boolean {
  return event.genAi.spanType === 'invoke_agent' || Boolean(event.genAi.agent.name);
}

function messageMetadataFromRawSpan(raw: string | null): Record<string, unknown> {
  const genAi = genAiRecordFromRawSpan(raw);
  const content = recordField(genAi, 'content');
  if (!content) return {};
  const systemInstruction =
    contentText(content.system_instructions) ??
    messageTextForRole(content.input_messages, 'system');
  const userMessage = messageTextForRole(content.input_messages, 'user');
  const assistantMessage = messageTextForRole(content.output_messages, 'assistant');
  return {
    ...(systemInstruction ? { systemInstruction } : {}),
    ...(userMessage ? { userMessage } : {}),
    ...(assistantMessage ? { assistantMessage } : {}),
  };
}

function genAiRecordFromRawSpan(raw: string | null): Record<string, unknown> | null {
  return genAiFromSpanRecord(parseJsonRecord(raw));
}

/**
 * Derive the structured GenAI projection from a parsed span record's flat
 * OTel attributes. `raw_span_json` stores only the OTel standard shape
 * (flat `gen_ai.*` attribute keys), so the `gen_ai` object is always
 * reconstructed from attributes at read time.
 */
function genAiFromSpanRecord(span: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!span) return null;
  const attributes = recordField(span, 'attributes');
  if (!attributes) return null;
  const derived = genAISemanticsFromAttributes(attributes, { trustedJsonValues: true });
  return derived ? (derived as Record<string, unknown>) : null;
}

function recordField(
  record: Record<string, unknown> | null,
  key: string,
): Record<string, unknown> | null {
  const value = record?.[key];
  return isRecord(value) ? value : null;
}

function genAiSpanType(value: string | null): ConversationGenAiSemantics['spanType'] {
  switch (value) {
    case 'inference':
    case 'embeddings':
    case 'retrieval':
    case 'execute_tool':
    case 'create_agent':
    case 'invoke_agent':
    case 'invoke_workflow':
      return value;
    case 'tool':
    case 'tool_call':
    case 'tool_result':
      return 'execute_tool';
    case 'agent':
      return 'invoke_agent';
    case 'workflow':
      return 'invoke_workflow';
    case 'reasoning':
      return 'inference';
    default:
      return null;
  }
}

function trajectoryKindForSpan(span: OTelSpan): string {
  switch (span.gen_ai?.span_type) {
    case 'inference':
      return 'reasoning';
    case 'execute_tool':
      return 'tool_call';
    case 'invoke_agent':
      return 'agent';
    case 'invoke_workflow':
      return 'workflow';
    case 'embeddings':
    case 'retrieval':
    case 'create_agent':
      return span.gen_ai.span_type;
    default:
      return 'other';
  }
}

function trajectoryEventStatus(
  record: ConversationTrajectoryRecord,
): ConversationTrajectoryEventStatus {
  if (boolean(record.is_error)) return 'error';
  const status = text(record.status)?.toUpperCase();
  if (status === 'ERROR') return 'error';
  if (status === 'OK') return 'ok';
  return 'unknown';
}

function compareTrajectoryEvents(
  a: ConversationTrajectoryEvent,
  b: ConversationTrajectoryEvent,
): number {
  return (
    a.sequence - b.sequence || trajectoryEventKindSort(a.kind) - trajectoryEventKindSort(b.kind)
  );
}

function trajectoryEventKindSort(kind: ConversationTrajectoryEventKind): number {
  switch (kind) {
    case 'input_message':
      return 0;
    case 'span':
      return 1;
    case 'output_message':
      return 2;
    case 'event':
      return 3;
  }
}

function dedupeSystemMessages(
  events: readonly ConversationTrajectoryEvent[],
): ConversationTrajectoryEvent[] {
  const seen = new Set<string>();
  return events.filter((event) => {
    if (event.kind !== 'input_message' || event.content.role !== 'system') return true;
    const message = event.content.text?.replace(/\s+/g, ' ').trim();
    if (!message || seen.has(message)) return false;
    seen.add(message);
    return true;
  });
}

function conversationIdForSpan(span: OTelSpan): string {
  return text(span.conversation_id) ?? text(span.gen_ai?.conversation_id) ?? span.trace_id;
}

function compareSpans(a: OTelSpan, b: OTelSpan): number {
  return a.start_ms - b.start_ms || a.span_id.localeCompare(b.span_id);
}

function contentText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (!Array.isArray(value)) return null;
  const parts = value.map(messagePartText).filter(Boolean);
  return parts.length > 0 ? parts.join('\n') : null;
}

function messageTextForRole(value: unknown, role: ConversationMessageRole): string | null {
  if (!Array.isArray(value)) return null;
  const parts = value
    .filter(isRecord)
    .filter((item) => item.role === role)
    .map(messageContent)
    .filter(Boolean);
  return parts.length > 0 ? parts.join('\n') : null;
}

function messageContent(value: Record<string, unknown>): string {
  if (typeof value.content === 'string') return value.content;
  if (Array.isArray(value.content))
    return value.content.map(messagePartText).filter(Boolean).join('\n');
  if (Array.isArray(value.parts))
    return value.parts.map(messagePartText).filter(Boolean).join('\n');
  return typeof value.text === 'string' ? value.text : '';
}

function messagePartText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return '';
  if (typeof value.text === 'string') return value.text;
  return typeof value.content === 'string' ? value.content : '';
}

function attributeText(
  attributes: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  return firstText(keys.map((key) => jsonText(attributes[key])));
}

function jsonText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (value === null || value === undefined) return null;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function firstText(values: readonly (string | null | undefined)[]): string | null {
  return (
    values.find((value): value is string => typeof value === 'string' && value.length > 0) ?? null
  );
}

function safeStringify(value: unknown): string | null {
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function parseJsonRecord(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normalizedToolName(value: unknown): string | null {
  const name = text(value);
  return !name || name.toLowerCase() === 'unknown' ? null : name;
}

function integer(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? Math.floor(parsed) : 0;
}

function number(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function nullableBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : null;
  if (typeof value === 'string') {
    if (value === 'true' || value === '1') return true;
    if (value === 'false' || value === '0') return false;
  }
  return null;
}

function boolean(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') return value === 'true' || value === '1';
  return false;
}

function stringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(text).filter((item): item is string => item !== null);
  if (typeof value !== 'string' || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.map(text).filter((item): item is string => item !== null)
      : [];
  } catch {
    return [];
  }
}
