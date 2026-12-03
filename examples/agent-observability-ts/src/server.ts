/**
 * Provon agent-observability-ts: a minimal Hono agent instrumented with OpenTelemetry.
 *
 * The agent reads incoming `baggage` + `traceparent` headers when present,
 * creates an agent root span and a tool child span, and exports traces via
 * OTLP/HTTP to Provon (default `http://127.0.0.1:3000/v1/traces`, override the
 * base endpoint with `OTEL_EXPORTER_OTLP_ENDPOINT`).
 *
 * It stays deliberately small so the contract is easy to reason about:
 *   request in  ->  agent root span
 *   lookup      ->  child span with `tool.name=kb_lookup`
 *   response out
 */
import { serve } from '@hono/node-server';
import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import {
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
  CompositePropagator,
} from '@opentelemetry/core';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { Hono } from 'hono';

const OTLP_ENDPOINT = process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? 'http://127.0.0.1:3000';
const SERVICE_NAME = process.env.OTEL_SERVICE_NAME ?? 'agent-observability-ts';

const provider = new NodeTracerProvider({
  resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: SERVICE_NAME }),
  spanProcessors: [
    new BatchSpanProcessor(
      new OTLPTraceExporter({ url: `${OTLP_ENDPOINT.replace(/\/$/, '')}/v1/traces` }),
      {
        scheduledDelayMillis: 50,
        maxExportBatchSize: 32,
      },
    ),
  ],
});
propagation.setGlobalPropagator(
  new CompositePropagator({
    propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()],
  }),
);
provider.register();

const tracer = trace.getTracer(SERVICE_NAME);

const REPLIES: Record<string, string> = {
  'I want my money back for order #1234': 'Refund issued for order #1234.',
  'Can I return a final-sale item?': 'Final-sale items are not returnable.',
  hi: 'HI',
};

const app = new Hono();

app.post('/chat', async (c) => {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(c.req.header() ?? {})) {
    if (typeof v === 'string') headers[k.toLowerCase()] = v;
  }
  const parentCtx = propagation.extract(context.active(), headers);
  const baggage = propagation.getBaggage(parentCtx);
  const taskId = baggage?.getEntry('provon.task_id')?.value;
  const taskRunId = baggage?.getEntry('provon.task_run_id')?.value;

  return await tracer.startActiveSpan(
    'agent.chat',
    { kind: SpanKind.SERVER },
    parentCtx,
    async (root) => {
      if (taskId) root.setAttribute('provon.task_id', taskId);
      if (taskRunId) root.setAttribute('provon.task_run_id', taskRunId);

      try {
        const { input } = (await c.req.json()) as { input: string };
        root.setAttribute('agent.input.length', input.length);

        const output = await tracer.startActiveSpan(
          'tool.kb_lookup',
          { kind: SpanKind.INTERNAL, attributes: { 'tool.name': 'kb_lookup' } },
          (child) => {
            const reply = REPLIES[input] ?? "I'm not sure how to help with that.";
            child.setAttribute('kb.hit', input in REPLIES);
            child.end();
            return reply;
          },
        );

        root.setAttribute('agent.output.length', output.length);
        root.setStatus({ code: SpanStatusCode.OK });
        return c.json({ output });
      } catch (err) {
        root.setStatus({
          code: SpanStatusCode.ERROR,
          message: err instanceof Error ? err.message : String(err),
        });
        throw err;
      } finally {
        root.end();
      }
    },
  );
});

app.get('/healthz', (c) => c.json({ ok: true }));

const port = Number(process.env.PORT ?? 3000);
serve({ fetch: app.fetch, port }, (info) => {
  console.log(
    `agent-observability-ts listening on http://localhost:${info.port} (OTLP → ${OTLP_ENDPOINT})`,
  );
});

async function shutdown() {
  try {
    await provider.shutdown();
  } catch {
    /* best-effort */
  } finally {
    process.exit(0);
  }
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
