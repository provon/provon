/**
 * Worker-side MCP span.
 *
 * The Worker runtime already exports its own OTel traces/logs through
 * Wrangler's `[observability]` config; we do not pull the Node OTLP SDK into
 * the edge bundle. This keeps the same span shape as the Node tool gateway so the
 * outcome/audit classification is identical, and deliberately carries no
 * arguments, content, URL or secret — attributes are emitted through the shared
 * neutral builder only.
 *
 * Tests can install a capture sink to assert the bounded attribute set without
 * depending on the runtime's observability pipeline. Production never sets a
 * sink, so the span is a pure attribute builder that the runtime can export.
 */

import type { SpanEvent } from '@provon/telemetry-schema';
import { buildMcpSpanAttributes, type McpTelemetryInput } from '@provon/mcp/telemetry';
import type { McpOutcomeCategory } from '@provon/mcp/jsonrpc';
import type { JsonObject } from '@provon/telemetry-schema/json';

export interface McpSpanEndOverride {
  code?: number;
  outcome?: McpOutcomeCategory;
  error?: string;
}

export interface McpSpan {
  readonly attributes: JsonObject;
  readonly events: SpanEvent[];
  addEvents: (events: readonly SpanEvent[]) => void;
  end: (over?: McpSpanEndOverride) => void;
}

/** Test hook: receive every finished span's bounded attributes. */
export type McpSpanSink = (attributes: JsonObject, events?: readonly SpanEvent[]) => void;

let sink: McpSpanSink | null = null;

/** Test-only: install a sink that receives each finished span's attributes. */
export function setMcpSpanSink(next: McpSpanSink | null): void {
  sink = next;
}

export function startWorkerMcpSpan(input: McpTelemetryInput): McpSpan {
  const attributes = buildMcpSpanAttributes(input);
  const events: SpanEvent[] = [];
  return {
    attributes,
    events,
    addEvents: (incoming) => events.push(...incoming),
    end: (over) => {
      if (over?.outcome) attributes['mcp.outcome'] = over.outcome;
      if (typeof over?.code === 'number') attributes['mcp.rpcResponseStatusCode'] = over.code;
      // Edge telemetry is collected by the runtime; a test sink lets the workerd
      // suite assert the bounded attribute set end-to-end.
      sink?.(attributes, events);
    },
  };
}
