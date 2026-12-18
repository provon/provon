// Selects the spans a trace hook still owes the server.
//
// Transcript projection is deterministic: every event span has a stable id,
// so re-uploads are idempotent. The expensive part is sending the whole
// transcript on every PostToolUse (O(n²) bytes over a session). Child event
// spans are immutable records and are sent only until OTLP intake acknowledges
// their ids. The mutable root is sent when its content changes or when a
// terminal/barrier event forces the final aggregate.

import { createHash } from 'node:crypto';
import type { OTelSpan } from '@provon/telemetry-schema';

export interface IncrementalTraceUpload {
  /** Root (when required) + fresh child spans, in projection order. */
  spans: OTelSpan[];
  /** Stable ids of the fresh child spans; persist these only after ACK. */
  freshSpanIds: string[];
  /** Whether any child span was newly selected. */
  hasFreshChildren: boolean;
  /** Whether the root span was included. */
  rootIncluded: boolean;
  /** Stable hash of the projected root, when a root exists. */
  rootHash?: string;
}

export interface SelectIncrementalTraceSpansOptions {
  previousRootHash?: string;
  forceRoot?: boolean;
}

export function selectIncrementalTraceSpans(
  spans: readonly OTelSpan[],
  ackedSpanIds: ReadonlySet<string>,
  options: SelectIncrementalTraceSpansOptions = {},
): IncrementalTraceUpload {
  const root = spans.find((span) => span.parent_span_id === null) ?? null;
  const freshChildren = spans.filter(
    (span) => span.parent_span_id !== null && !ackedSpanIds.has(span.span_id),
  );
  const rootHash = root ? hashRootSpan(root) : undefined;
  const rootChanged = Boolean(rootHash && rootHash !== options.previousRootHash);
  const includeRoot = Boolean(root && (options.forceRoot || rootChanged));

  const uploadSpans = [...(includeRoot && root ? [root] : []), ...freshChildren];

  return {
    spans: uploadSpans,
    freshSpanIds: freshChildren.map((span) => span.span_id),
    hasFreshChildren: freshChildren.length > 0,
    rootIncluded: includeRoot,
    ...(rootHash ? { rootHash } : {}),
  };
}

/** Conversation id carried by the projection's root span. */
export function traceConversationId(spans: readonly OTelSpan[]): string | null {
  const root = spans.find((span) => span.parent_span_id === null);
  return root?.conversation_id ?? null;
}

export function hashRootSpan(root: OTelSpan): string {
  // The host event name is transport metadata attached to resource attributes;
  // it must not make the same session root look changed on every trigger.
  const resourceAttributes = { ...root.resource_attributes };
  delete resourceAttributes['provon.hook'];
  const stableRoot: OTelSpan = { ...root, resource_attributes: resourceAttributes };
  return createHash('sha256').update(stableJsonStringify(stableRoot)).digest('hex');
}

function stableJsonStringify(value: unknown): string {
  return JSON.stringify(value, (_key, candidate) => {
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      return Object.fromEntries(
        Object.keys(candidate as Record<string, unknown>)
          .sort()
          .map((key) => [key, (candidate as Record<string, unknown>)[key]]),
      );
    }
    return candidate;
  });
}
