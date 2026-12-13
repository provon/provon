import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  GUARDRAIL_MATCH_EVENT,
  GUARDRAIL_PLUGIN_ID_ATTRIBUTE,
  guardrailHitsFromSpans,
} from '@provon/observability/guardrails/hits';
import { isTraceSummaryMaterializer } from '@provon/observability/trace-summary/materialization';
import { createDuckDBTraceStore } from '@provon/telemetry-store/traces/trace-store';
import { DuckDBTelemetrySummaryQueryService } from '@provon/telemetry-store/queries/telemetry-summary-query-service';
import { createDuckDBExecutor } from '../../../services/node-server/src/platform/duckdb/query-executor.js';
import { ensureDuckDBTelemetrySchema } from '../../../services/node-server/src/platform/duckdb/schema.js';
import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';
import { prepareNormalizedTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import { buildTraceSemanticProjection } from '@provon/observability/trace/semantic-projection';
import { OTelSpanSchema } from '@provon/telemetry-schema';
import { SUBAGENT_NAMES, WORK_AGENT_WORKFLOW_NAME } from './seed-data.js';
import { buildDemoReports, buildEngineeringAIUsageReport } from './telemetry.js';

const anchorMs = Date.UTC(2026, 9, 10, 12, 0, 0);
const reports = buildDemoReports(anchorMs);
const allSpans = reports.flatMap((report) => report.spans);
const allLogs = reports.flatMap((report) => report.logs);

describe('buildDemoReports telemetry seed', () => {
  it('produces historical and recent Work Agent reports', () => {
    expect(reports.length).toBeGreaterThanOrEqual(300);
    expect(
      reports.some((report) => report.spans.some((span) => span.trace_id.includes('recent'))),
    ).toBe(true);
    expect(reports.some((report) => report.id.includes('engineering'))).toBe(false);
    expect(
      reports.some((report) =>
        report.spans.some((span) => span.attributes['provon.seed.scenario'] === 'work-agent'),
      ),
    ).toBe(true);
  });

  it('builds subagent traces under the work-agent workflow without a manager agent', () => {
    const agentNames = new Set(
      allSpans
        .map((span) => span.gen_ai?.agent?.name)
        .filter((name): name is string => Boolean(name)),
    );
    expect([...agentNames].sort()).toEqual([...SUBAGENT_NAMES].sort());
    const rootSpans = allSpans.filter((span) => span.parent_span_id === null);
    expect(rootSpans.length).toBeGreaterThan(0);
    for (const span of rootSpans) {
      expect(span.name).toBe(`invoke_workflow ${WORK_AGENT_WORKFLOW_NAME}`);
      expect(span.gen_ai?.workflow?.name).toBe(WORK_AGENT_WORKFLOW_NAME);
      expect(span.resource_attributes['service.name']).toBe('provon-work-agent');
    }
  });

  it('mixes production and staging without engineering cost data', () => {
    const environments = new Set(allSpans.map((span) => span.attributes.environment));
    expect(environments).toEqual(new Set(['production', 'staging']));
    const production = allSpans.filter(
      (span) => span.attributes.environment === 'production',
    ).length;
    const ratio = production / allSpans.length;
    expect(ratio).toBeGreaterThan(0.8);
    expect(ratio).toBeLessThan(0.9);
  });

  // Fixed CPU work over 9k+ spans through strict zod parsing; it exceeds the
  // 5s default timeout on contended CI runners.
  it('normalizes every span through the strict zod schema and the write normalizer', () => {
    for (const span of allSpans) {
      expect(() => OTelSpanSchema.parse(span), `span ${span.span_id} failed schema`).not.toThrow();
      const normalized = normalizeTelemetrySpan(span);
      expect(normalized.trace_id).toBe(span.trace_id);
      expect(() => prepareNormalizedTelemetrySpanForWrite(normalized)).not.toThrow();
    }
    expect(allSpans.length).toBeGreaterThan(1000);
  }, 30_000);

  it('builds a valid semantic projection for every trace', () => {
    const traceIds = new Set(allSpans.map((span) => span.trace_id));
    expect(traceIds.size).toBeGreaterThan(300);
    for (const traceId of traceIds) {
      const spans = allSpans.filter((span) => span.trace_id === traceId);
      const projection = buildTraceSemanticProjection({ traceId, spans, fidelity: 'full' });
      expect(projection.trace_id).toBe(traceId);
      expect(projection.steps.length).toBe(spans.length);
      expect(Number.isFinite(projection.summed_tokens)).toBe(true);
    }
  });

  it('keeps report run/verdict linkage and conversation evidence for consumers', () => {
    for (const report of reports) {
      const spansByTrace = new Map<string, typeof allSpans>();
      for (const span of report.spans) {
        const list = spansByTrace.get(span.trace_id) ?? [];
        list.push(span);
        spansByTrace.set(span.trace_id, list);
      }
      for (const run of report.report.runs) {
        const verdict = report.report.verdicts.find(
          (candidate) => candidate.task_run_id === run.task_run_id,
        );
        expect(verdict, `verdict for ${run.task_run_id}`).toBeDefined();
        expect(
          report.spans.some((span) => span.span_id === run.root_span_id),
          `root span ${run.root_span_id} for ${run.trace_id}`,
        ).toBe(true);
        const traceSpans = spansByTrace.get(run.trace_id) ?? [];
        expect(
          traceSpans.some((span) => span.conversation_id),
          `conversation span for ${run.trace_id}`,
        ).toBe(true);
      }
    }
  });

  it('shows retries, timeouts, and recovered runs', () => {
    const timeoutSpans = allSpans.filter((span) => span.gen_ai?.error_type === 'timeout');
    expect(timeoutSpans.length).toBeGreaterThan(0);
    const retryEvents = allSpans.filter((span) =>
      span.events.some((event) => event.name === 'tool.retry.scheduled'),
    );
    expect(retryEvents.length).toBeGreaterThan(0);
    const recoverySpans = allSpans.filter((span) =>
      span.events.some((event) => event.attributes['recovered_from'] === 'timeout'),
    );
    expect(recoverySpans.length).toBeGreaterThan(0);

    const recoveredRuns = reports
      .flatMap((report) => report.report.runs)
      .filter((run) => run.error_span_count > 0 && run.http_status === 200);
    expect(recoveredRuns.length).toBeGreaterThan(0);
  });

  it('emits enforced gateway guardrail decisions with the same event shape as the gateway', () => {
    const guardEvents = allSpans.flatMap((span) =>
      span.events
        .filter((event) => event.name === GUARDRAIL_MATCH_EVENT)
        .map((event) => ({ span, event })),
    );
    expect(guardEvents.length).toBeGreaterThan(0);

    const plugins = new Set(
      guardEvents.map(({ event }) => event.attributes[GUARDRAIL_PLUGIN_ID_ATTRIBUTE]),
    );
    const actions = new Set(
      guardEvents.map(({ event }) => event.attributes['provon.guard.action']),
    );
    expect(plugins.size).toBeGreaterThanOrEqual(3);
    expect(actions).toEqual(new Set(['block', 'transform', 'audit']));

    for (const { event } of guardEvents) {
      expect(typeof event.attributes[GUARDRAIL_PLUGIN_ID_ATTRIBUTE]).toBe('string');
      expect(['input', 'output']).toContain(event.attributes['provon.guard.direction']);
      expect(typeof event.attributes['provon.guard.metric']).toBe('string');
    }

    const blockRuns = reports.flatMap((report) => report.report.runs);
    const blocked = blockRuns.filter((run) => run.error === 'guardrail_blocked');
    expect(blocked.length).toBeGreaterThan(0);
    expect(blocked.every((run) => run.http_status === 409)).toBe(true);

    const serialized = JSON.stringify(allSpans);
    expect(serialized).toContain('blocked this exchange because a guardrail');
    expect(serialized).toContain('transformed by the Provon Gateway guardrail');
  });

  // Spins up a fresh DuckDB file and round-trips thousands of rows; the 5s
  // default timeout is too tight on contended CI runners.
  it('round-trips event facts and rebuilds guardrail summaries in a fresh database', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'provon-demo-telemetry-'));
    const executor = createDuckDBExecutor({ localPath: join(directory, 'telemetry.duckdb') });
    const projectId = 'pro_demo_telemetry';
    const guardSpans = allSpans.filter((span) =>
      span.events.some((event) => event.name === GUARDRAIL_MATCH_EVENT),
    );
    const traceIds = [...new Set(guardSpans.map((span) => span.trace_id))];
    const traceIdSet = new Set(traceIds);
    const spans = allSpans.filter((span) => traceIdSet.has(span.trace_id));
    const expectedEvents = new Map(spans.map((span) => [span.span_id, span.events]));

    try {
      await ensureDuckDBTelemetrySchema(executor);
      const { rows: columns } = await executor.execute<{ column_name: string }>({
        sql: "SELECT column_name FROM information_schema.columns WHERE table_name = 'spans'",
        params: [],
      });
      expect(columns.map((column) => column.column_name)).toContain('events_json');
      expect(columns.map((column) => column.column_name)).not.toContain('guardrail_hits');

      const store = createDuckDBTraceStore({ executor });
      await store.appendSpans(projectId, spans.map(prepareNormalizedTelemetrySpanForWrite));
      const { rows: persisted } = await executor.execute<{
        span_id: string;
        events_json: string;
        raw_span_json: string;
      }>({
        sql: 'SELECT span_id, events_json, raw_span_json FROM spans WHERE project_id = $1',
        params: [projectId],
      });
      expect(persisted).toHaveLength(spans.length);
      for (const row of persisted) {
        expect(JSON.parse(row.events_json)).toEqual(expectedEvents.get(row.span_id));
        const payload = JSON.parse(row.raw_span_json);
        expect(payload).not.toHaveProperty('events');
        expect(payload).not.toHaveProperty('guardrail_hits');
        expect(payload).not.toHaveProperty('gen_ai');
        expect(payload).not.toHaveProperty('user');
      }

      if (!isTraceSummaryMaterializer(store)) throw new Error('Missing trace materializer');
      await store.materializeSummariesForTraceIds(projectId, traceIds);
      const query = new DuckDBTelemetrySummaryQueryService({ executor });
      const summaries = await query.listTraces(projectId, { traceIds, limit: traceIds.length });
      expect(summaries).toHaveLength(traceIds.length);
      for (const summary of summaries) {
        const traceSpans = spans.filter((span) => span.trace_id === summary.trace_id);
        expect(summary.guardrail_hits).toEqual(guardrailHitsFromSpans(traceSpans));
      }
      const projected = await store.listSpans(projectId, {
        includePayload: false,
        limit: spans.length,
      });
      expect(projected.spans).toHaveLength(spans.length);
      for (const span of projected.spans) {
        expect(span.events).toEqual(expectedEvents.get(span.span_id));
      }
      for (const source of guardSpans) {
        const full = await store.getSpan(projectId, source.trace_id, source.span_id);
        expect(full?.events).toEqual(source.events);
      }

      const hits = guardrailHitsFromSpans(spans);
      const stats = await query.getGuardrailStats(projectId, {
        range: { startMs: Math.min(...spans.map((span) => span.start_ms)), endMs: anchorMs },
        pluginIds: Object.keys(hits),
      });
      expect(stats.rules.map((rule) => rule.pluginId).sort()).toEqual(Object.keys(hits).sort());
      for (const rule of stats.rules) {
        expect(rule.hitCount).toBe(hits[rule.pluginId]);
        expect(rule.traceCount).toBe(
          summaries.filter((summary) => summary.guardrail_hits[rule.pluginId]).length,
        );
      }
    } finally {
      await executor.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it('varies cache usage, finish reasons, and models', () => {
    expect(allSpans.some((span) => (span.gen_ai?.usage.cache_creation_input_tokens ?? 0) > 0)).toBe(
      true,
    );
    expect(allSpans.some((span) => span.gen_ai?.response.finish_reasons?.includes('length'))).toBe(
      true,
    );
    const models = new Set(
      allSpans
        .map((span) => span.gen_ai?.request.model)
        .filter((model): model is string => Boolean(model)),
    );
    expect(models.size).toBeGreaterThanOrEqual(4);
  });

  it('emits logs and metrics alongside spans', () => {
    expect(allLogs.length).toBeGreaterThan(100);
    const metrics = reports.flatMap((report) => report.metrics);
    expect(metrics.length).toBeGreaterThan(100);
  });

  function messagePartTypes(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((message) => {
      const parts = (message as { parts?: unknown } | null)?.parts;
      if (!Array.isArray(parts)) return [];
      return parts
        .map((part) =>
          part && typeof part === 'object' ? (part as { type?: unknown }).type : undefined,
        )
        .filter((type): type is string => typeof type === 'string');
    });
  }

  it('projects every structured output message onto the durable attribute channel', () => {
    // The detail pane reads gen_ai.* attributes after persistence; a span that
    // only carries the structured gen_ai.content output would render an empty
    // Output despite having an answer (notably invoke_agent).
    for (const span of allSpans) {
      if (span.gen_ai?.content?.output_messages) {
        expect(
          span.attributes['gen_ai.output.messages'],
          `${span.span_id} missing output attribute`,
        ).toBeDefined();
      }
    }
    const engineering = buildEngineeringAIUsageReport(anchorMs);
    for (const span of engineering.spans) {
      if (span.gen_ai?.content?.output_messages) {
        expect(span.attributes['gen_ai.output.messages'], `${span.span_id}`).toBeDefined();
      }
    }
  });

  it('attaches tool definitions to every chat request in a tool loop', () => {
    const toolLoopChats = allSpans.filter((span) => {
      if (span.attributes['gen_ai.operation.name'] !== 'chat') return false;
      const types = [
        ...messagePartTypes(span.attributes['gen_ai.input.messages']),
        ...messagePartTypes(span.attributes['gen_ai.output.messages']),
      ];
      return types.some((type) => type === 'tool_call' || type === 'tool_call_response');
    });
    expect(toolLoopChats.length).toBeGreaterThan(0);
    for (const span of toolLoopChats) {
      expect(
        span.attributes['gen_ai.tool.definitions'],
        `${span.span_id} missing tool definitions`,
      ).toBeDefined();
    }
  });

  it('reconciles report aggregate cost with the sum of span costs', () => {
    for (const report of reports) {
      const spanCost = report.spans.reduce(
        (total, span) => total + (span.gen_ai?.cost.total_cost_usd ?? 0),
        0,
      );
      expect(Math.abs(spanCost - report.report.aggregate.total_cost_usd)).toBeLessThan(
        Math.max(0.01, report.report.aggregate.total_cost_usd * 0.02),
      );
    }
  });

  it('keeps the engineering cost report in its own environment', () => {
    const report = buildEngineeringAIUsageReport(anchorMs);
    const environments = new Set(report.spans.map((span) => span.attributes.environment));
    expect(environments).toEqual(new Set(['engineering']));
    const cost = report.spans.reduce(
      (total, span) => total + (span.gen_ai?.cost.total_cost_usd ?? 0),
      0,
    );
    expect(cost).toBeGreaterThan(10_000);
    expect(report.report.runs).toHaveLength(312);
  });
});
