import type { McpGuardrailResult } from '@provon/mcp/guardrail';
type SpanEvent = NonNullable<McpGuardrailResult['events']>[number];
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { buildMcpSpanAttributes, type McpTelemetryInput } from '@provon/mcp/telemetry';
import type { McpOutcomeCategory } from '@provon/mcp/jsonrpc';

const tracer = trace.getTracer('@provon/node-server-mcp');

export interface McpSpanEndOverride {
  code?: number;
  outcome?: McpOutcomeCategory;
  error?: string;
}

export interface McpSpan {
  addEvents: (events: readonly SpanEvent[]) => void;
  end: (over?: McpSpanEndOverride) => void;
}

/**
 * Start a bounded outbound MCP client span. Attributes come from the shared
 * `buildMcpSpanAttributes` (method, tool, server id, outcome, rpc code). Tool
 * arguments, content bodies, upstream URLs and secrets are NEVER attached.
 */
export function startMcpSpan(input: McpTelemetryInput): McpSpan {
  const span = tracer.startSpan(`MCP ${input.method}`, { kind: SpanKind.CLIENT });
  span.setAttributes(buildMcpSpanAttributes(input) as Record<string, string | number>);
  return {
    addEvents: (events) => {
      for (const event of events)
        span.addEvent(
          event.name,
          event.attributes as Record<string, string | number | boolean>,
          new Date(event.time_ms),
        );
    },
    end: (over = {}) => {
      if (typeof over.code === 'number') {
        span.setAttribute('mcp.rpcResponseStatusCode', over.code);
      }
      if (over.outcome) {
        span.setAttribute('mcp.outcome', over.outcome);
      }
      if (over.error) {
        span.setStatus({ code: SpanStatusCode.ERROR, message: over.error.slice(0, 200) });
      } else {
        span.setStatus({ code: SpanStatusCode.OK });
      }
      span.end();
    },
  };
}
