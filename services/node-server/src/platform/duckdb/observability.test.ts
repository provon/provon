import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDuckDBExecutor, type DuckDBExecutor } from './query-executor.js';
import { DuckDBTraceStore } from '@provon/telemetry-store/traces/trace-store';
import { createDuckDBTelemetrySummaryQueryService } from '@provon/telemetry-store/queries/telemetry-summary-query-service';
import { telemetrySpanRow } from '@provon/telemetry-store/ingestion/row-projections';
import { duckDbInsertOrReplaceQuery } from '@provon/telemetry-store/duckdb/sql';
import { SPAN_STORAGE_COLUMNS } from '@provon/telemetry-store/traces/span-projection';
import { createTraceSummaryProjector } from '@provon/telemetry-store/traces/append-only-trace-summary-projector';
import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';
import { TRACE_DETAIL_SPAN_BUDGET } from '@provon/observability/conversation/span-budget';

let executor: DuckDBExecutor;
afterEach(async () => {
  await executor?.close();
});
describe('telemetry summary guardrail queries', () => {
  it('counts all traces before pagination, preserves other rules and replacement ingestion', async () => {
    executor = createDuckDBExecutor({ localPath: ':memory:' });
    const schema = await readFile(
      new URL(
        import.meta.resolve('@provon/telemetry-store/duckdb/migrations/0001_init_telemetry.sql'),
      ),
      'utf8',
    );
    for (const statement of schema.split(';').filter((part) => part.trim()))
      await executor.execute({ sql: statement, params: [] });
    const store = new DuckDBTraceStore({ executor });
    const writes = Array.from({ length: 120 }, (_, i) => {
      const span = normalizeTelemetrySpan({
        trace_id: `t-${String(i).padStart(3, '0')}`,
        span_id: `s-${i}`,
        name: 'chat',
        start_ms: 100 + i,
        end_ms: 300 + i,
        events: [0, 1].map(() => ({
          name: 'provon.guard.match',
          time_ms: 200 + i,
          attributes: { 'provon.guard.plugin.id': 'provon.guard.pii' },
        })),
      });
      return { sourceSpan: span, enrichedSpan: span };
    });
    await store.appendSpans('p', writes);
    await store.appendSpans('p', [writes[0]!]);
    await store.materializeSummariesForTraceIds(
      'p',
      writes.map((w) => w.enrichedSpan.trace_id),
    );
    const service = createDuckDBTelemetrySummaryQueryService({ executor });
    const range = { startMs: 0, endMs: 1000 };
    expect(
      (await service.getGuardrailStats('p', { range, pluginIds: ['provon.guard.pii'] })).rules,
    ).toEqual([{ pluginId: 'provon.guard.pii', hitCount: 240, traceCount: 120 }]);
    expect(
      (await service.getGuardrailStats('other', { range, pluginIds: ['provon.guard.pii'] }))
        .rules[0]?.traceCount,
    ).toBe(0);
    const first = await service.listTraces('p', {
      range,
      filters: [
        {
          type: 'arrayOptions',
          column: 'guardrail_rules',
          operator: 'any of',
          value: ['provon.guard.pii'],
        },
      ],
      limit: 50,
    });
    const last = first.at(-1)!;
    const second = await service.listTraces('p', {
      range,
      filters: [
        {
          type: 'arrayOptions',
          column: 'guardrail_rules',
          operator: 'any of',
          value: ['provon.guard.pii'],
        },
      ],
      limit: 50,
      cursor: { startedAt: last.started_at, traceId: last.trace_id },
    });
    expect(first.length).toBe(50);
    expect(second.length).toBe(50);
    expect(new Set([...first, ...second].map((t) => t.trace_id)).size).toBe(100);
    expect(
      (
        await service.getTraceStats('p', {
          range,
          filters: [
            {
              type: 'arrayOptions',
              column: 'guardrail_rules',
              operator: 'any of',
              value: ['provon.guard.pii'],
            },
          ],
          bucketMs: 1000,
        })
      ).buckets[0]?.trace_count,
    ).toBe(120);
    expect(
      await service.listTraces('p', {
        range,
        filters: [
          {
            type: 'arrayOptions',
            column: 'guardrail_rules',
            operator: 'any of',
            value: ['provon.guard.old-rule'],
          },
        ],
      }),
    ).toEqual([]);
    const fromSpans = createDuckDBTelemetrySummaryQueryService({
      executor,
      querySource: 'append-only-spans',
    });
    expect(
      (
        await fromSpans.listTraces('p', {
          range,
          filters: [
            {
              type: 'arrayOptions',
              column: 'guardrail_rules',
              operator: 'any of',
              value: ['provon.guard.pii'],
            },
          ],
          limit: 1,
        })
      )[0]?.guardrail_hits,
    ).toEqual({ 'provon.guard.pii': 2 });
    const replacement = normalizeTelemetrySpan({ ...writes[0]!.enrichedSpan, events: [] });
    await store.appendSpans('p', [{ sourceSpan: replacement, enrichedSpan: replacement }]);
    await store.materializeSummariesForTraceIds('p', [replacement.trace_id]);
    expect(
      (await service.getGuardrailStats('p', { range, pluginIds: ['provon.guard.pii'] })).rules,
    ).toEqual([{ pluginId: 'provon.guard.pii', hitCount: 238, traceCount: 119 }]);
    expect(
      (await fromSpans.getGuardrailStats('p', { range, pluginIds: ['provon.guard.pii'] })).rules,
    ).toEqual([{ pluginId: 'provon.guard.pii', hitCount: 238, traceCount: 119 }]);
  });

  it.each([true, false])(
    'round-trips authoritative events and rejects incomplete summary evidence (retainPayload=%s)',
    async (retainPayload) => {
      executor = createDuckDBExecutor({ localPath: ':memory:' });
      const schema = await readFile(
        new URL(
          import.meta.resolve('@provon/telemetry-store/duckdb/migrations/0001_init_telemetry.sql'),
        ),
        'utf8',
      );
      for (const statement of schema.split(';').filter((part) => part.trim()))
        await executor.execute({ sql: statement, params: [] });
      const event = { name: 'custom.event', time_ms: 110, attributes: { evidence: 'kept' } };
      const match = {
        name: 'provon.guard.match',
        time_ms: 111,
        attributes: { 'provon.guard.plugin.id': 'provon.guard.pii' },
      };
      const span = normalizeTelemetrySpan({
        trace_id: 't',
        span_id: 's',
        name: 'chat',
        start_ms: 100,
        end_ms: 120,
        events: [event, match, match],
      });
      const row = telemetrySpanRow('p', { sourceSpan: span, enrichedSpan: span }, 123, {
        retainPayload,
      });
      await executor.execute(duckDbInsertOrReplaceQuery('spans', SPAN_STORAGE_COLUMNS, [row]));
      const store = new DuckDBTraceStore({ executor });
      const service = createDuckDBTelemetrySummaryQueryService({ executor });
      await store.materializeSummariesForTraceIds('p', ['t']);
      expect((await store.getSpan('p', 't', 's'))?.events).toEqual([event, match, match]);
      expect((await store.listSpans('p', { includePayload: false })).spans[0]?.events).toEqual([
        event,
        match,
        match,
      ]);
      expect((await service.listTraces('p'))[0]?.guardrail_hits).toEqual({ 'provon.guard.pii': 2 });
      await executor.execute({ sql: 'UPDATE spans SET events_json = NULL', params: [] });
      await expect(store.materializeSummariesForTraceIds('p', ['t'])).rejects.toThrow('event');
      expect((await service.listTraces('p'))[0]?.guardrail_hits).toEqual({ 'provon.guard.pii': 2 });
    },
  );

  it('selects the latest append-only span before interpreting events and fully recomputes late arrivals', async () => {
    executor = createDuckDBExecutor({ localPath: ':memory:' });
    const schema = await readFile(
      new URL(
        import.meta.resolve('@provon/telemetry-store/duckdb/migrations/0001_init_telemetry.sql'),
      ),
      'utf8',
    );
    for (const statement of schema.split(';').filter((part) => part.trim()))
      await executor.execute({ sql: statement, params: [] });
    await executor.execute({
      sql: 'CREATE TABLE history_spans AS SELECT * FROM spans WHERE FALSE',
      params: [],
    });
    const make = (spanId: string, rule: string | null) =>
      normalizeTelemetrySpan({
        trace_id: 't',
        span_id: spanId,
        name: 'chat',
        start_ms: 100,
        end_ms: 120,
        events: rule
          ? [
              {
                name: 'provon.guard.match',
                time_ms: 111,
                attributes: { 'provon.guard.plugin.id': rule },
              },
            ]
          : [],
      });
    const first = make('s', 'provon.guard.pii');
    const updated = make('s', null);
    const late = make('s2', 'provon.guard.tool-call-denylist');
    for (const [span, time] of [
      [first, 1],
      [first, 1],
      [updated, 2],
      [late, 3],
    ] as const) {
      const row = telemetrySpanRow('p', { sourceSpan: span, enrichedSpan: span }, time, {
        retainPayload: false,
      });
      const query = duckDbInsertOrReplaceQuery('history_spans', SPAN_STORAGE_COLUMNS, [row]);
      await executor.execute({ ...query, sql: query.sql.replace('INSERT OR REPLACE', 'INSERT') });
    }
    const service = createDuckDBTelemetrySummaryQueryService({
      executor,
      spansTable: 'history_spans',
      querySource: 'append-only-spans',
    });
    const traces = await service.listTraces('p', { range: { startMs: 0, endMs: 200 } });
    expect(traces[0]?.span_count).toBe(2);
    expect(traces[0]?.guardrail_hits).toEqual({ 'provon.guard.tool-call-denylist': 1 });
    const rows = await createTraceSummaryProjector({
      executor,
      spansTable: 'history_spans',
      tableShape: 'append-only',
    }).projectTraceSummaryRows('p', ['t']);
    expect(JSON.parse(rows[0]!.guardrail_hits)).toEqual({ 'provon.guard.tool-call-denylist': 1 });
    expect(rows[0]?.span_count).toBe(2);
  });

  it('evaluates any/all/none across separate spans for summaries and span rollups', async () => {
    executor = createDuckDBExecutor({ localPath: ':memory:' });
    const schema = await readFile(
      new URL(
        import.meta.resolve('@provon/telemetry-store/duckdb/migrations/0001_init_telemetry.sql'),
      ),
      'utf8',
    );
    for (const statement of schema.split(';').filter((part) => part.trim()))
      await executor.execute({ sql: statement, params: [] });
    const store = new DuckDBTraceStore({ executor });
    const span = (traceId: string, spanId: string, rules: string[]) => {
      const normalized = normalizeTelemetrySpan({
        trace_id: traceId,
        span_id: spanId,
        name: 'chat',
        start_ms: 100,
        end_ms: 200,
        events: rules.map((rule) => ({
          name: 'provon.guard.match',
          time_ms: 150,
          attributes: { 'provon.guard.plugin.id': rule },
        })),
      });
      return { sourceSpan: normalized, enrichedSpan: normalized };
    };
    await store.appendSpans('p', [
      span('both', 'a', ['provon.guard.pii']),
      span('both', 'b', ['provon.guard.tool-call-denylist']),
      span('both', 'c', []),
      span('pii', 'd', ['provon.guard.pii']),
      span('clean', 'e', []),
    ]);
    await store.appendSpans('other', [
      span('foreign', 'f', ['provon.guard.pii', 'provon.guard.tool-call-denylist']),
    ]);
    await store.materializeSummariesForTraceIds('p', ['both', 'pii', 'clean']);
    const range = { startMs: 0, endMs: 1000 };
    for (const querySource of ['summaries', 'append-only-spans'] as const) {
      const service = createDuckDBTelemetrySummaryQueryService({ executor, querySource });
      const query = (operator: 'any of' | 'all of' | 'none of', value: string[]) => ({
        range,
        filters: [{ type: 'arrayOptions' as const, column: 'guardrail_rules', operator, value }],
      });
      const both = await service.listTraces(
        'p',
        query('all of', ['provon.guard.pii', 'provon.guard.tool-call-denylist']),
      );
      expect(both.map((trace) => trace.trace_id)).toEqual(['both']);
      expect(both[0]?.span_count).toBe(3);
      expect(both[0]?.guardrail_hits).toEqual({
        'provon.guard.pii': 1,
        'provon.guard.tool-call-denylist': 1,
      });
      expect(
        (
          await service.listTraces(
            'p',
            query('any of', ['provon.guard.pii', 'provon.guard.tool-call-denylist']),
          )
        )
          .map((trace) => trace.trace_id)
          .sort(),
      ).toEqual(['both', 'pii']);
      expect(
        (await service.listTraces('p', query('none of', ['provon.guard.pii']))).map(
          (trace) => trace.trace_id,
        ),
      ).toEqual(['clean']);
      expect(
        (
          await service.getTraceStats('p', {
            ...query('all of', ['provon.guard.pii', 'provon.guard.tool-call-denylist']),
            bucketMs: 1000,
          })
        ).buckets[0]?.trace_count,
      ).toBe(1);
      expect(await service.listTraces('p', query('any of', ['invalid']))).toEqual([]);
      const multiRule = query('all of', ['provon.guard.pii', 'provon.guard.tool-call-denylist']);
      expect(
        await service.listTraces('p', {
          ...multiRule,
          filters: [
            ...multiRule.filters,
            { type: 'number', column: 'span_count', operator: '>', value: 3 },
          ],
        }),
      ).toEqual([]);
    }
  });
});

describe('real DuckDB span and summary regression behavior', () => {
  it('filters listSpans by ingested_at for ingestedAfterMs and by start_ms for time bounds, scoped per project', async () => {
    const { directory, executor: local } = await fileExecutor();
    try {
      await bootstrapSchema(local);
      const store = new DuckDBTraceStore({ executor: local });
      const row = (traceId: string, startMs: number, ingestedAt: number, projectId = 'p') => {
        const normalized = normalizeTelemetrySpan({
          trace_id: traceId,
          span_id: `${traceId}-s`,
          name: 'chat',
          start_ms: startMs,
          end_ms: startMs + 10,
          events: [],
        });
        return telemetrySpanRow(
          projectId,
          { sourceSpan: normalized, enrichedSpan: normalized },
          ingestedAt,
          { retainPayload: false },
        );
      };
      for (const candidate of [
        row('r1', 100, 1000),
        row('r2', 200, 500),
        row('r3', 300, 1500),
        row('o1', 150, 900, 'other'),
      ]) {
        await local.execute(duckDbInsertOrReplaceQuery('spans', SPAN_STORAGE_COLUMNS, [candidate]));
      }

      const byIngested = await store.listSpans('p', { ingestedAfterMs: 1200 });
      expect(byIngested.spans.map((span) => span.trace_id).sort()).toEqual(['r3']);

      const byBounds = await store.listSpans('p', { startMs: 150, endMs: 250 });
      expect(byBounds.spans.map((span) => span.trace_id)).toEqual(['r2']);

      const allProjectRows = await store.listSpans('p');
      expect(allProjectRows.spans.map((span) => span.trace_id).sort()).toEqual(['r1', 'r2', 'r3']);

      const foreign = await store.listSpans('other', { ingestedAfterMs: 0 });
      expect(foreign.spans.map((span) => span.trace_id)).toEqual(['o1']);
      expect(
        (await store.listSpans('p', { ingestedAfterMs: 0 })).spans.some(
          (span) => span.trace_id === 'o1',
        ),
      ).toBe(false);
    } finally {
      await local.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('paginates trace spans with a stable cursor without repeating rows', async () => {
    const { directory, executor: local } = await fileExecutor();
    try {
      await bootstrapSchema(local);
      const store = new DuckDBTraceStore({ executor: local });
      const writes = Array.from({ length: 5 }, (_, index) => {
        const normalized = normalizeTelemetrySpan({
          trace_id: 'trace-a',
          span_id: `s-${index}`,
          name: 'chat',
          start_ms: 100 + index * 10,
          end_ms: 110 + index * 10,
          events: [],
        });
        return { sourceSpan: normalized, enrichedSpan: normalized };
      });
      await store.appendSpans('p', writes);

      const seen: string[] = [];
      let cursor: { startMs: number; spanId: string } | undefined;
      for (let page = 0; page < 5; page += 1) {
        const result = await store.listTraceSpansPage('p', 'trace-a', { limit: 2, cursor });
        seen.push(...result.spans.map((span) => span.span_id));
        cursor = result.pagination.nextCursor ?? undefined;
        if (!cursor) break;
      }
      expect(seen).toEqual(['s-0', 's-1', 's-2', 's-3', 's-4']);
      expect(new Set(seen).size).toBe(5);
    } finally {
      await local.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('keeps aggregate conversation totals when filtering by a member user id', async () => {
    const { directory, executor: local } = await fileExecutor();
    try {
      await bootstrapSchema(local);
      const store = new DuckDBTraceStore({ executor: local });
      const trace = (
        traceId: string,
        userId: string,
        inputTokens: number,
        outputTokens: number,
        startMs: number,
      ) => {
        const normalized = normalizeTelemetrySpan({
          trace_id: traceId,
          span_id: `${traceId}-s`,
          name: 'chat',
          start_ms: startMs,
          end_ms: startMs + 10,
          events: [],
          attributes: {
            'user.id': userId,
            'conversation.id': 'conv-1',
            'gen_ai.usage.input_tokens': inputTokens,
            'gen_ai.usage.output_tokens': outputTokens,
          },
        });
        return { sourceSpan: normalized, enrichedSpan: normalized };
      };
      await store.appendSpans('p', [
        trace('u1-trace', 'u1', 3, 5, 100),
        trace('u2-trace', 'u2', 7, 11, 200),
      ]);
      await store.materializeSummariesForTraceIds('p', ['u1-trace', 'u2-trace']);
      const service = createDuckDBTelemetrySummaryQueryService({ executor: local });

      const unfiltered = await service.listConversations('p');
      expect(unfiltered.map((conversation) => conversation.conversation_id)).toEqual(['conv-1']);
      expect(unfiltered[0]?.span_count).toBe(2);
      expect(unfiltered[0]?.total_tokens).toBe(26);
      const filtered = await service.listConversations('p', { userId: 'u1' });
      expect(filtered.map((conversation) => conversation.conversation_id)).toEqual(['conv-1']);
      expect(filtered[0]?.span_count).toBe(2);
      expect(filtered[0]?.total_tokens).toBe(26);
      expect([...(filtered[0]?.user_ids ?? [])].sort()).toEqual(['u1', 'u2']);
      expect(await service.listConversations('p', { userId: 'nobody' })).toEqual([]);
    } finally {
      await local.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('retains raw attributes on the payload tier while outline reads project hot columns only', async () => {
    const { directory, executor: local } = await fileExecutor();
    try {
      await bootstrapSchema(local);
      const store = new DuckDBTraceStore({ executor: local });
      const normalized = normalizeTelemetrySpan({
        trace_id: 't',
        span_id: 's',
        name: 'chat',
        start_ms: 100,
        end_ms: 110,
        events: [],
        attributes: {
          'custom.tenant': 'acme',
          'gen_ai.request.model': 'gpt-4o-mini',
        },
      });
      await store.appendSpans('p', [{ sourceSpan: normalized, enrichedSpan: normalized }]);

      const outline = await store.listSpans('p', { includePayload: false });
      expect(outline.spans[0]?.attributes).toEqual({});
      const payload = await store.listSpans('p', { includePayload: true });
      expect(payload.spans[0]?.attributes).toMatchObject({ 'custom.tenant': 'acme' });
      expect(payload.spans[0]?.gen_ai?.request.model).toBe('gpt-4o-mini');
    } finally {
      await local.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('returns a zero row for a requested guardrail plugin with no matching summaries', async () => {
    const { directory, executor: local } = await fileExecutor();
    try {
      await bootstrapSchema(local);
      const store = new DuckDBTraceStore({ executor: local });
      const normalized = normalizeTelemetrySpan({
        trace_id: 't',
        span_id: 's',
        name: 'chat',
        start_ms: 100,
        end_ms: 110,
        events: [
          {
            name: 'provon.guard.match',
            time_ms: 105,
            attributes: { 'provon.guard.plugin.id': 'provon.guard.pii' },
          },
        ],
      });
      await store.appendSpans('p', [{ sourceSpan: normalized, enrichedSpan: normalized }]);
      await store.materializeSummariesForTraceIds('p', ['t']);
      const service = createDuckDBTelemetrySummaryQueryService({ executor: local });
      const stats = await service.getGuardrailStats('p', {
        range: { startMs: 0, endMs: 1000 },
        pluginIds: ['provon.guard.pii', 'provon.guard.tool-call-denylist'],
      });
      expect(stats.rules).toEqual([
        { pluginId: 'provon.guard.pii', hitCount: 1, traceCount: 1 },
        { pluginId: 'provon.guard.tool-call-denylist', hitCount: 0, traceCount: 0 },
      ]);
    } finally {
      await local.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('counts spans per project and clears only the requested project', async () => {
    const { directory, executor: local } = await fileExecutor();
    try {
      await bootstrapSchema(local);
      const store = new DuckDBTraceStore({ executor: local });
      const write = (traceId: string, spanId: string, _projectId: string) => {
        const normalized = normalizeTelemetrySpan({
          trace_id: traceId,
          span_id: spanId,
          name: 'chat',
          start_ms: 100,
          end_ms: 110,
          events: [],
        });
        return { sourceSpan: normalized, enrichedSpan: normalized };
      };
      await store.appendSpans('p', [
        write('a', 'a1', 'p'),
        write('b', 'b1', 'p'),
        write('c', 'c1', 'p'),
      ]);
      await store.appendSpans('other', [write('d', 'd1', 'other'), write('e', 'e1', 'other')]);
      await expect(store.countSpans('p')).resolves.toBe(3);
      await expect(store.countSpans('other')).resolves.toBe(2);

      await store.materializeSummariesForTraceIds('p', ['a', 'b', 'c']);
      const service = createDuckDBTelemetrySummaryQueryService({ executor: local });
      expect((await service.listTraces('p')).length).toBe(3);

      await store.clear('p');
      await expect(store.countSpans('p')).resolves.toBe(0);
      await expect(store.countSpans('other')).resolves.toBe(2);
      expect(await service.listTraces('p')).toEqual([]);
      expect(await store.listTraceSpans('other', 'd')).toHaveLength(1);
    } finally {
      await local.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('caps outline reads at the real detail-view span budget and flags truncation', async () => {
    const { directory, executor: local } = await fileExecutor();
    try {
      await bootstrapSchema(local);
      const store = new DuckDBTraceStore({ executor: local });
      const budget = TRACE_DETAIL_SPAN_BUDGET.maxSpans;
      const rows = Array.from({ length: budget + 1 }, (_, index) => {
        const normalized = normalizeTelemetrySpan({
          trace_id: 'budget-trace',
          span_id: `b-${String(index).padStart(4, '0')}`,
          name: 'chat',
          start_ms: 100 + index,
          end_ms: 110 + index,
          events: [],
        });
        return telemetrySpanRow(
          'p',
          { sourceSpan: normalized, enrichedSpan: normalized },
          1000 + index,
          { retainPayload: false },
        );
      });
      for (let offset = 0; offset < rows.length; offset += 250) {
        await local.execute(
          duckDbInsertOrReplaceQuery(
            'spans',
            SPAN_STORAGE_COLUMNS,
            rows.slice(offset, offset + 250),
          ),
        );
      }

      const overBudget = await store.listTraceSpansForTraceIds('p', ['budget-trace'], {
        budget: TRACE_DETAIL_SPAN_BUDGET,
        payloadTier: 'outline',
      });
      expect(overBudget.spans).toHaveLength(budget);
      expect(overBudget.truncated).toBe(true);

      const underBudget = await store.listTraceSpansForTraceIds('p', ['empty-trace'], {
        budget: TRACE_DETAIL_SPAN_BUDGET,
        payloadTier: 'outline',
      });
      expect(underBudget.spans).toHaveLength(0);
      expect(underBudget.truncated).toBe(false);
    } finally {
      await local.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('orders equal-start spans by span id and continues the keyset cursor without repeats', async () => {
    const { directory, executor: local } = await fileExecutor();
    try {
      await bootstrapSchema(local);
      const store = new DuckDBTraceStore({ executor: local });
      const write = (spanId: string) => {
        const normalized = normalizeTelemetrySpan({
          trace_id: 'tie-trace',
          span_id: spanId,
          name: 'chat',
          start_ms: 500,
          end_ms: 510,
          events: [],
        });
        return { sourceSpan: normalized, enrichedSpan: normalized };
      };
      await store.appendSpans('p', [write('z-last'), write('a-first')]);

      const first = await store.listTraceSpansPage('p', 'tie-trace', { limit: 1 });
      expect(first.spans.map((span) => span.span_id)).toEqual(['a-first']);
      const second = await store.listTraceSpansPage('p', 'tie-trace', {
        limit: 1,
        cursor: first.pagination.nextCursor!,
      });
      expect(second.spans.map((span) => span.span_id)).toEqual(['z-last']);
      expect(second.pagination.nextCursor).toBeNull();
    } finally {
      await local.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('parses per-span events_json rows back into structured span events', async () => {
    const { directory, executor: local } = await fileExecutor();
    try {
      await bootstrapSchema(local);
      const store = new DuckDBTraceStore({ executor: local });
      const write = (spanId: string, eventName: string, timeMs: number) => {
        const normalized = normalizeTelemetrySpan({
          trace_id: 'event-trace',
          span_id: spanId,
          name: 'chat',
          start_ms: timeMs,
          end_ms: timeMs + 10,
          events: [{ name: eventName, time_ms: timeMs + 5, attributes: {} }],
        });
        return { sourceSpan: normalized, enrichedSpan: normalized };
      };
      await store.appendSpans('p', [
        write('a', 'custom.start', 100),
        write('b', 'custom.end', 120),
      ]);

      const spans = await store.listTraceSpans('p', 'event-trace');
      expect(spans.flatMap((span) => span.events.map((event) => event.name)).sort()).toEqual([
        'custom.end',
        'custom.start',
      ]);
    } finally {
      await local.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('joins deduplicated append-only summaries to their spans for the overview on real DuckDB', async () => {
    const { directory, executor: local } = await fileExecutor();
    try {
      await bootstrapSchema(local);
      const writer = new DuckDBTraceStore({ executor: local });
      const span = (spanId: string, startMs: number) => {
        const normalized = normalizeTelemetrySpan({
          trace_id: 'overview-trace',
          span_id: spanId,
          name: 'chat',
          start_ms: startMs,
          end_ms: startMs + 10,
          events: [],
        });
        return { sourceSpan: normalized, enrichedSpan: normalized };
      };
      await writer.appendSpans('p', [span('a', 100), span('b', 120)]);
      await writer.materializeSummariesForTraceIds('p', ['overview-trace']);

      const reader = new DuckDBTraceStore({ executor: local, tableShape: 'append-only' });
      const overview = await reader.getTraceOverview('p', 'overview-trace');
      if (!overview) throw new Error('expected trace overview');
      expect(overview.summary.spanCount).toBe(2);
      expect(overview.spanSummaries.map((item) => item.spanId)).toEqual(['a', 'b']);
      expect(overview.totalSpanCount).toBe(2);
    } finally {
      await local.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

async function fileExecutor() {
  const directory = await mkdtemp(join(tmpdir(), 'provon-obs-'));
  return {
    directory,
    executor: createDuckDBExecutor({ localPath: join(directory, 'telemetry.duckdb') }),
  };
}

async function bootstrapSchema(executor: DuckDBExecutor) {
  const schema = await readFile(
    new URL(
      import.meta.resolve('@provon/telemetry-store/duckdb/migrations/0001_init_telemetry.sql'),
    ),
    'utf8',
  );
  for (const statement of schema.split(';').filter((part) => part.trim())) {
    await executor.execute({ sql: statement, params: [] });
  }
}
