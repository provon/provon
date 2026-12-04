/**
 * Provon agent-observability-ts: a minimal Hono agent instrumented with OpenTelemetry.
 *
 * The agent extracts incoming W3C context, emits an agent root span and a tool
 * child span using the normalized GenAI attributes Provon projects into
 * conversations, and exports traces over OTLP/HTTP.
 *
 * It stays deliberately small so the contract is easy to reason about:
 *   request in  ->  invoke_agent root span with the user goal
 *   lookup      ->  execute_tool child span with arguments and result
 *   response out ->  root span with the final answer
 */
import { randomUUID } from 'node:crypto';

import { serve } from '@hono/node-server';
import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { Hono } from 'hono';

const API_KEY = process.env.PROVON_API_KEY;

if (!API_KEY) {
  console.error('PROVON_API_KEY is required (project key with telemetry:ingest).');
  process.exit(1);
}

const OTLP_ENDPOINT = process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? 'http://127.0.0.1:3000';
const SERVICE_NAME = process.env.OTEL_SERVICE_NAME ?? 'agent-observability-ts';
const DEFAULT_CONVERSATION_ID = 'conv-agent-observability-ts';

const provider = new NodeTracerProvider({
  resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: SERVICE_NAME }),
  spanProcessors: [
    new BatchSpanProcessor(
      new OTLPTraceExporter({
        url: `${OTLP_ENDPOINT.replace(/\/$/, '')}/v1/traces`,
        headers: { authorization: `Bearer ${API_KEY}` },
      }),
      {
        scheduledDelayMillis: 50,
        maxExportBatchSize: 32,
      },
    ),
  ],
});
propagation.setGlobalPropagator(new W3CTraceContextPropagator());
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
  const conversationId = c.req.header('x-otel-gen-ai-conversation-id') ?? DEFAULT_CONVERSATION_ID;

  return await tracer.startActiveSpan(
    'agent.chat',
    { kind: SpanKind.SERVER },
    parentCtx,
    async (root) => {
      root.setAttributes({
        'gen_ai.operation.name': 'invoke_agent',
        'gen_ai.agent.name': 'kb-support-agent',
        'gen_ai.conversation.id': conversationId,
      });

      try {
        const { input } = (await c.req.json()) as { input: string };
        root.setAttribute(
          'gen_ai.input.messages',
          JSON.stringify([{ role: 'user', content: input }]),
        );

        const callId = randomUUID();
        const output = await tracer.startActiveSpan(
          'tool.kb_lookup',
          {
            kind: SpanKind.INTERNAL,
            attributes: {
              'gen_ai.operation.name': 'execute_tool',
              'gen_ai.tool.name': 'kb_lookup',
              'gen_ai.tool.call.id': callId,
              'gen_ai.tool.call.arguments': JSON.stringify({ query: input }),
              'gen_ai.conversation.id': conversationId,
            },
          },
          (child) => {
            const hit = input in REPLIES;
            const reply = REPLIES[input] ?? "I'm not sure how to help with that.";
            child.setAttribute('gen_ai.tool.call.result', JSON.stringify({ reply, hit }));
            child.end();
            return reply;
          },
        );

        root.setAttribute(
          'gen_ai.output.messages',
          JSON.stringify([{ role: 'assistant', content: output }]),
        );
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

const port = Number(process.env.PORT ?? 3001);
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
