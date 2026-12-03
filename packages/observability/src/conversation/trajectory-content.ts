/**
 * On-demand trajectory step content service.
 *
 * The bounded outline carries the exact current/previous foreground inference
 * span keys needed to reconstruct one step. A request therefore reads only the
 * addressed spans; it never hydrates an entire trace and needs no runtime cache.
 */
import type { JsonValue, OTelSpan } from '@provon/telemetry-schema';
import type { TracePayloadReader, TraceSpanKey } from '../trace/store.js';
import { continuationInputDelta } from './message-continuity.js';
import {
  trajectoryStepContentKey,
  type TrajectoryContentMap,
  type TrajectoryStepContent,
  type TrajectoryStepContentRef,
} from './trajectory-outline.js';
import { buildTraceSemanticProjection } from '../trace/semantic-projection.js';

export interface GetTrajectoryContentOptions {
  signal?: AbortSignal;
}

export async function getTrajectoryContent(
  reader: TracePayloadReader,
  projectId: string,
  refs: readonly TrajectoryStepContentRef[],
  opts: GetTrajectoryContentOptions = {},
): Promise<TrajectoryContentMap> {
  const uniqueRefs = dedupeRefs(refs);
  if (uniqueRefs.length === 0) return {};

  const spanKeys = uniqueSpanKeys(uniqueRefs);
  const spans = await reader.listTraceSpansByKeys(projectId, spanKeys, {
    signal: opts.signal,
  });
  const spansByKey = new Map(spans.map((span) => [spanKey(span), span]));

  const contents: TrajectoryContentMap = {};
  for (const ref of uniqueRefs) {
    const entry = stepContent(ref, spansByKey);
    if (entry) contents[trajectoryStepContentKey(ref)] = entry;
  }
  return contents;
}

function stepContent(
  ref: TrajectoryStepContentRef,
  spansByKey: ReadonlyMap<string, OTelSpan>,
): TrajectoryStepContent | null {
  const current = inferenceMessages(spansByKey.get(traceSpanKey(ref.currentSpan)));
  if (!current) return null;
  // `previousSpan` is a conversation-order predecessor, not a tree parent. Its
  // input/output transcript is only a baseline for removing history already
  // represented by the prior step. If either continuity cannot be proven or
  // the predecessor is unavailable, returning the current full input preserves
  // correctness at the cost of possible repetition.
  const previous = ref.previousSpan
    ? inferenceMessages(spansByKey.get(traceSpanKey(ref.previousSpan)))
    : null;
  return {
    input_messages: previous
      ? (continuationInputDelta(
          previous.input_messages,
          previous.output_messages,
          current.input_messages,
        ) ?? current.input_messages)
      : current.input_messages,
    output_messages: current.output_messages,
  };
}

function inferenceMessages(span: OTelSpan | undefined): {
  input_messages: JsonValue[];
  output_messages: JsonValue[];
} | null {
  if (!span) return null;
  const projection = buildTraceSemanticProjection({
    traceId: span.trace_id,
    spans: [span],
    fidelity: 'full',
  });
  const step = projection.steps.find(
    (candidate) => candidate.span_id === span.span_id && candidate.kind === 'model_call',
  );
  if (!step) return null;
  return {
    input_messages: jsonArray(step.context.input_messages),
    output_messages: jsonArray(step.context.output_messages),
  };
}

function jsonArray(value: unknown): JsonValue[] {
  return Array.isArray(value) ? value : [];
}

function dedupeRefs(refs: readonly TrajectoryStepContentRef[]): TrajectoryStepContentRef[] {
  const seen = new Set<string>();
  const result: TrajectoryStepContentRef[] = [];
  for (const ref of refs) {
    const key = trajectoryStepContentKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(ref);
  }
  return result;
}

function uniqueSpanKeys(refs: readonly TrajectoryStepContentRef[]): TraceSpanKey[] {
  const byKey = new Map<string, TraceSpanKey>();
  for (const ref of refs) {
    byKey.set(traceSpanKey(ref.currentSpan), ref.currentSpan);
    if (ref.previousSpan) byKey.set(traceSpanKey(ref.previousSpan), ref.previousSpan);
  }
  return [...byKey.values()];
}

function traceSpanKey(key: TraceSpanKey): string {
  return `${key.traceId}:${key.spanId}`;
}

function spanKey(span: OTelSpan): string {
  return `${span.trace_id}:${span.span_id}`;
}
