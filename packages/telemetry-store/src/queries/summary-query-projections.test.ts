import { describe, expect, it } from 'vitest';

import { duckDbIdentifier } from '../duckdb/sql.js';
import { compileSqlObject } from '../sql/query-executor.js';
import { DEFAULT_SPANS_TABLE, DEFAULT_TRACE_SUMMARIES_TABLE } from '../schema/table-names.js';
import {
  buildConversationSummaryReadQuery,
  buildObservedUserSummaryReadQuery,
  buildTraceIssueCountsReadQuery,
  buildTraceSummaryReadQuery,
  buildTraceSummaryStatsReadQuery,
  conversationSummaryFromProjectionRow,
  observedUserSummaryFromProjectionRow,
  traceSummaryFromProjectionRow,
} from './summary-query-projections.js';
import { createDuckDBTelemetrySummaryQueryService } from './telemetry-summary-query-service.js';
import type { CompiledSqlQuery, TelemetryQueryExecutor } from '../sql/query-executor.js';
import { basinSqlTelemetrySqlDialect } from '../sql/dialect.js';

const TEST_PROJECT_ID = 'protest';

const source = {
  project: TEST_PROJECT_ID,
  spansTable: duckDbIdentifier(DEFAULT_SPANS_TABLE),
  traceSummariesTable: duckDbIdentifier(DEFAULT_TRACE_SUMMARIES_TABLE),
};

describe('buildTraceSummaryReadQuery', () => {
  it('builds one anchor-centred window with older, anchor, and newer branches', () => {
    const compiled = compileSqlObject(
      buildTraceSummaryReadQuery(source, {
        anchorWindow: { startedAt: 100, traceId: 'trace_1', olderLimit: 3, newerLimit: 2 },
        filters: [
          {
            type: 'stringOptions',
            column: 'conversationId',
            operator: 'any of',
            value: ['conv_1'],
          },
        ],
        range: { startMs: 0, endMs: 200 },
      }),
    );

    expect(compiled.sql).toContain('older_window AS');
    expect(compiled.sql).toContain('anchor_window AS');
    expect(compiled.sql).toContain('newer_window AS');
    expect(compiled.sql).toContain('UNION ALL');
    expect(compiled.sql).toContain('ORDER BY started_at DESC, trace_id DESC');
    expect(compiled.params).toEqual(expect.arrayContaining([100, 'trace_1', 'conv_1', 4, 3]));
  });

  it('omits a window branch when its limit is zero', () => {
    const compiled = compileSqlObject(
      buildTraceSummaryReadQuery(source, {
        anchorWindow: { startedAt: 100, traceId: 'trace_1', olderLimit: 0, newerLimit: 2 },
      }),
    );

    expect(compiled.sql).not.toContain('older_window AS');
    expect(compiled.sql).toContain('anchor_window AS');
    expect(compiled.sql).toContain('newer_window AS');
  });

  it('uses summary equality for trace id searches without scanning spans', () => {
    const compiled = compileSqlObject(
      buildTraceSummaryReadQuery(source, {
        query: 'trace_1',
        searchType: ['trace-id'],
        range: { startMs: 100, endMs: 200 },
      }),
    );

    expect(compiled.sql).toContain('"trace_id" = $');
    expect(compiled.sql).not.toContain('matched_trace_ids AS');
    expect(compiled.sql).not.toContain('FROM "spans" AS s');
    expect(compiled.sql).not.toContain('span_payloads');
    expect(compiled.sql).not.toContain('raw_span_json');
    expect(compiled.sql).not.toContain('json_extract');
  });

  it('scans spans only for span id searches', () => {
    const compiled = compileSqlObject(
      buildTraceSummaryReadQuery(source, {
        query: 'span_1',
        searchType: ['span-id'],
        range: { startMs: 100, endMs: 200 },
      }),
    );

    expect(compiled.sql).toContain('matched_trace_ids AS');
    expect(compiled.sql).toContain('FROM "spans" AS s');
    expect(compiled.sql).toContain('"span_id" = $');
  });

  it('uses projected previews instead of raw JSON for content searches', () => {
    const compiled = compileSqlObject(
      buildTraceSummaryReadQuery(source, {
        query: 'hello',
        searchType: ['content'],
        range: { startMs: 100, endMs: 200 },
      }),
    );

    expect(compiled.sql).toContain('"input_preview"');
    expect(compiled.sql).toContain('"output_preview"');
    expect(compiled.sql).not.toContain('span_payloads');
    expect(compiled.sql).not.toContain('raw_span_json');
    expect(compiled.sql).not.toContain('json_extract');
  });

  it('pushes event_date filters into matched trace search source scans', () => {
    const compiled = compileSqlObject(
      buildTraceSummaryReadQuery(source, {
        query: 'hello',
        searchType: ['content'],
        range: { startMs: 86_400_000, endMs: 172_800_000 },
      }),
    );

    expect(compiled.sql).toContain('matched_trace_ids AS');
    expect(compiled.sql).toContain('s.start_ms >= $');
    expect(compiled.sql).toContain('s.start_ms <= $');
    expect(compiled.sql).toContain('s.event_date >= $');
    expect(compiled.sql).toContain('s.event_date <= $');
    expect(compiled.params).toContain('1970-01-02');
    expect(compiled.params).toContain('1970-01-03');
  });

  it('rejects summary trace searches without an explicit range', () => {
    expect(() =>
      compileSqlObject(
        buildTraceSummaryReadQuery(source, {
          query: 'hello',
          searchType: ['content'],
        }),
      ),
    ).toThrow(/explicit time range/);
  });

  it('dedupes append-only trace summary rows before applying read filters', () => {
    const compiled = compileSqlObject(
      buildTraceSummaryReadQuery(
        { ...source, summaryTableShape: 'append-only' },
        {
          range: { startMs: 100, endMs: 200 },
        },
      ),
    );

    expect(compiled.sql).toContain('"deduped_trace_summaries" AS');
    expect(compiled.sql).toContain('row_number() OVER');
    expect(compiled.sql).toContain('PARTITION BY project_id, trace_id');
    expect(compiled.sql).toContain('FROM "deduped_trace_summaries"');
    const rankedInput = compiled.sql.slice(
      compiled.sql.indexOf('row_number() OVER'),
      compiled.sql.indexOf(') ranked_trace_summaries'),
    );
    expect(rankedInput).toContain('event_date >= $');
    expect(rankedInput).toContain('event_date <= $');
    expect(compiled.params).toContain('1970-01-01');
  });

  it('pushes trace id subsets into append-only trace summary deduplication', () => {
    const compiled = compileSqlObject(
      buildTraceSummaryReadQuery(
        { ...source, summaryTableShape: 'append-only' },
        {
          traceIds: ['trace-a', 'trace-b', 'trace-a', '  '],
          range: { startMs: 86_400_000, endMs: 172_800_000 },
        },
      ),
    );

    const rankedInput = compiled.sql.slice(
      compiled.sql.indexOf('row_number() OVER'),
      compiled.sql.indexOf(') ranked_trace_summaries'),
    );
    expect(rankedInput).toContain('trace_id IN ($');
    expect(rankedInput).toContain('event_date >= $');
    expect(rankedInput).toContain('event_date <= $');
    expect(rankedInput).not.toContain('trace-a');
    expect(compiled.params.filter((value) => value === 'trace-a')).toHaveLength(2);
    expect(compiled.params.filter((value) => value === 'trace-b')).toHaveLength(2);
    expect(compiled.params).toContain('1970-01-02');
    expect(compiled.params).toContain('1970-01-03');
  });

  it('aggregates filtered trace summaries into time buckets', () => {
    const compiled = compileSqlObject(
      buildTraceSummaryStatsReadQuery(source, {
        range: { startMs: 0, endMs: 3_600_000 },
        bucketMs: 300_000,
        level: ['error'],
      }),
    );

    expect(compiled.sql).toContain('AS bucket_start_ms');
    expect(compiled.sql).toContain('count(*) AS trace_count');
    expect(compiled.sql).toContain(
      "count(*) FILTER (WHERE (lower(status) = 'error' OR error_span_count > 0)) AS error_trace_count",
    );
    expect(compiled.sql).toContain('error_span_count > 0');
    expect(compiled.sql).toContain('GROUP BY bucket_start_ms');
  });

  it('scopes stats buckets to an exact trace id subset', () => {
    const compiled = compileSqlObject(
      buildTraceSummaryStatsReadQuery(source, {
        range: { startMs: 0, endMs: 3_600_000 },
        bucketMs: 300_000,
        traceIds: ['trace-a', 'trace-a', "trace'b"],
      }),
    );

    expect(compiled.sql).toContain('AND trace_id IN ($');
    expect(compiled.sql).not.toContain("trace'b");
    expect(compiled.params.slice(-2)).toEqual(['trace-a', "trace'b"]);
  });

  it('pushes conversation range into started_at and event_date filters', () => {
    const compiled = compileSqlObject(
      buildConversationSummaryReadQuery(source, {
        range: { startMs: 86_400_000, endMs: 172_800_000 },
      }),
    );

    expect(compiled.sql).toContain('started_at >= $');
    expect(compiled.sql).toContain('started_at <= $');
    expect(compiled.sql).toContain('event_date >= $');
    expect(compiled.sql).toContain('event_date <= $');
    expect(compiled.params).toContain('1970-01-02');
    expect(compiled.params).toContain('1970-01-03');
  });

  it('pushes user range into last_seen_at and event_date filters', () => {
    const compiled = compileSqlObject(
      buildObservedUserSummaryReadQuery(source, {
        range: { startMs: 86_400_000, endMs: 172_800_000 },
      }),
    );

    expect(compiled.sql).toContain('last_seen_at >= $');
    expect(compiled.sql).toContain('last_seen_at <= $');
    expect(compiled.sql).toContain('event_date >= $');
    expect(compiled.sql).toContain('event_date <= $');
    expect(compiled.params).toContain('1970-01-02');
    expect(compiled.params).toContain('1970-01-03');
  });

  it('pushes exact user ids into the summary source', () => {
    const compiled = compileSqlObject(
      buildObservedUserSummaryReadQuery(source, {
        userId: 'codex-local',
      }),
    );

    expect(compiled.sql).toContain('AND user_id = $');
    expect(compiled.params).toContain('codex-local');
    expect(compiled.sql).not.toContain('last_seen_at >=');
  });

  it('uses Basin SQL array functions when the R2 dialect is selected', () => {
    const compiled = compileSqlObject(
      buildConversationSummaryReadQuery(
        { ...source, sqlDialect: basinSqlTelemetrySqlDialect },
        {
          userId: 'user_1',
          range: { startMs: 100, endMs: 200 },
        },
      ),
    );

    expect(compiled.sql).toContain(`contains(coalesce(user_ids, ''), concat('"', $`);
    expect(compiled.sql).not.toContain('array_has');
    expect(compiled.sql).not.toContain('list_contains');
  });

  it('uses array membership for conversation user id filters', () => {
    const compiled = compileSqlObject(
      buildConversationSummaryReadQuery(source, {
        range: { startMs: 100, endMs: 200 },
        filters: [
          { column: 'userId', type: 'arrayOptions', operator: 'any of', value: ['codex-local'] },
        ],
      }),
    );

    expect(compiled.sql).toContain('list_has_any("user_ids", [$');
    expect(compiled.params).toContain('codex-local');
    expect(compiled.sql).not.toContain('"user_ids" IN');
  });

  it('uses a deduped append-only spans CTE and applies filters after trace rollup', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const service = createDuckDBTelemetrySummaryQueryService({
      executor,
      querySource: 'append-only-spans',
    });

    await service.listTraces(TEST_PROJECT_ID, {
      range: { startMs: 100, endMs: 200 },
      query: 'hello',
      searchType: ['content'],
      filters: [
        { column: 'provider', type: 'arrayOptions', operator: 'any of', value: ['openai'] },
      ],
    });

    const compiled = queries[0]!;
    expect(compiled.sql).toContain('"deduped_spans" AS');
    expect(compiled.sql).toContain('rollups AS');
    expect(compiled.sql).toContain('FROM "deduped_spans"');
    expect(compiled.sql).toContain('matched_trace_ids AS');
    expect(compiled.sql).toContain('event_date >= $');
    expect(compiled.sql).toContain('event_date <= $');
    expect(compiled.params).toContain('1970-01-01');
    expect(compiled.sql).toContain('started_at >= $');
    expect(compiled.sql).toContain('list_has_any("providers"');
  });

  it('returns mapped trace statistics from the summary read model', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute<T>(query) {
        const rows = query.sql.includes('all_count')
          ? [{ all_count: 4, error_count: 1, guardrail_count: 2 }]
          : [{ bucket_start_ms: 300_000, trace_count: 4, error_trace_count: 1 }];
        return { rows: rows as T[] };
      },
    };
    const service = createDuckDBTelemetrySummaryQueryService({ executor });

    const stats = await service.getTraceStats(TEST_PROJECT_ID, {
      range: { startMs: 0, endMs: 600_000 },
      bucketMs: 300_000,
    });

    expect(stats).toEqual({
      start_ms: 0,
      end_ms: 600_000,
      bucket_ms: 300_000,
      buckets: [{ bucket_start_ms: 300_000, trace_count: 4, error_trace_count: 1 }],
      issue_counts: { all: 4, errors: 1, guardrails: 2 },
    });
  });

  it('compiles issue counts without letting the selected issue narrow them', () => {
    const compiled = compileSqlObject(
      buildTraceIssueCountsReadQuery(source, {
        range: { startMs: 0, endMs: 3_600_000 },
        bucketMs: 300_000,
        issue: 'errors',
      }),
    );

    expect(compiled.sql).toContain('count(*) AS all_count');
    expect(compiled.sql).toContain(
      "count(*) FILTER (WHERE (lower(status) = 'error' OR error_span_count > 0)) AS error_count",
    );
    expect(compiled.sql).toContain('AS guardrail_count');
    expect(compiled.sql).not.toContain('AND (lower(status)');
    expect(compiled.sql).not.toContain('GROUP BY');
  });

  it('uses Basin SQL array membership filters for append-only span rollups', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const service = createDuckDBTelemetrySummaryQueryService({
      executor,
      querySource: 'append-only-spans',
      sqlDialect: basinSqlTelemetrySqlDialect,
    });

    await service.listTraces(TEST_PROJECT_ID, {
      range: { startMs: 100, endMs: 200 },
      filters: [
        { column: 'provider', type: 'arrayOptions', operator: 'any of', value: ['openai'] },
      ],
    });

    const compiled = queries[0]!;
    expect(compiled.sql).toContain(`contains(coalesce("providers", ''), concat('"', $`);
    expect(compiled.sql).not.toContain('array_has_any');
    expect(compiled.sql).not.toContain('list_has_any');
  });

  it('pushes exact user ids into append-only span sources without requiring a range', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const service = createDuckDBTelemetrySummaryQueryService({
      executor,
      querySource: 'append-only-spans',
    });

    await service.listUsers(TEST_PROJECT_ID, { userId: 'codex-local', limit: 1 });

    const compiled = queries[0]!;
    expect(compiled.sql).toContain('user_id = $');
    expect(compiled.params).toContain('codex-local');
    expect(compiled.sql).not.toContain('start_ms >=');
  });

  it('rejects append-only span trace searches without an explicit range', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute() {
        return { rows: [] };
      },
    };
    const service = createDuckDBTelemetrySummaryQueryService({
      executor,
      querySource: 'append-only-spans',
    });

    await expect(
      service.listTraces(TEST_PROJECT_ID, {
        query: 'hello',
        searchType: ['content'],
      }),
    ).rejects.toThrow(/explicit time range/);
  });

  it('applies conversation user membership after the rollup aggregates span totals', () => {
    const compiled = compileSqlObject(
      buildConversationSummaryReadQuery(source, { userId: 'user_1' }),
    );
    const sql = compiled.sql.replace(/\s+/g, ' ');
    expect(sql).toContain('sum(span_count) AS span_count');
    expect(sql).toContain('list_contains(user_ids, $');
    // The membership predicate filters grouped conversation rows; it cannot
    // reduce the summed span/token totals computed inside the rollup CTE.
    expect(sql.indexOf('sum(span_count) AS span_count')).toBeLessThan(
      sql.indexOf('list_contains(user_ids,'),
    );
    expect(compiled.params).toContain('user_1');
  });

  it('pushes conversation numeric filters into the aggregated rollup', () => {
    const compiled = compileSqlObject(
      buildConversationSummaryReadQuery(source, {
        filters: [
          { type: 'number', column: 'duration_ms', operator: '>', value: 1_000 },
          { type: 'number', column: 'total_tokens', operator: '>=', value: 100 },
        ],
      }),
    );
    const sql = compiled.sql.replace(/\s+/g, ' ');
    expect(sql).toContain('sum(input_tokens + output_tokens) AS total_tokens');
    expect(compiled.params).toEqual(expect.arrayContaining([1_000, 100]));
  });

  it('filters conversations by trace-level search types through matched trace ids', () => {
    const compiled = compileSqlObject(
      buildConversationSummaryReadQuery(source, {
        search: 'hello',
        searchType: ['input'],
        range: { startMs: 100, endMs: 200 },
      }),
    );
    const sql = compiled.sql.replace(/\s+/g, ' ');
    expect(sql).toContain('matched_trace_ids AS');
    expect(sql).toContain('matched_conversation_ids AS');
    expect(sql).toContain(
      'conversation_id IN (SELECT conversation_id FROM matched_conversation_ids)',
    );
    expect(sql).toContain('input_preview');
    expect(compiled.params).toContain('hello');
  });

  it('keeps conversation id search on the conversation rollup when no search type is supplied', () => {
    const compiled = compileSqlObject(
      buildConversationSummaryReadQuery(source, { search: 'conv-1' }),
    );
    const sql = compiled.sql.replace(/\s+/g, ' ');
    expect(sql).toContain('contains(lower(conversation_id), lower($');
    expect(sql).not.toContain('matched_conversation_ids AS');
  });

  it('maps conversation issues onto error and guardrail conditions', () => {
    const errors = compileSqlObject(buildConversationSummaryReadQuery(source, { issue: 'errors' }));
    expect(errors.sql.replace(/\s+/g, ' ')).toContain('error_span_count > 0');
    const guardrails = compileSqlObject(
      buildConversationSummaryReadQuery(source, { issue: 'guardrails' }),
    );
    const guardrailSql = guardrails.sql.replace(/\s+/g, ' ');
    expect(guardrailSql).toContain('json_keys(guardrail_hits)');
    expect(guardrailSql).toContain('conversation_id IN (');
  });

  it('filters append-only conversation lists by search type and issue', async () => {
    const queries: CompiledSqlQuery[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        queries.push(query);
        return { rows: [] };
      },
    };
    const service = createDuckDBTelemetrySummaryQueryService({
      executor,
      querySource: 'append-only-spans',
    });

    await service.listConversations(TEST_PROJECT_ID, {
      search: 'hello',
      searchType: ['output'],
      issue: 'guardrails',
      range: { startMs: 100, endMs: 200 },
    });

    const sql = queries[0]!.sql.replace(/\s+/g, ' ');
    expect(sql).toContain('matched_conversation_ids AS');
    expect(sql).toContain('output_preview');
    expect(sql).toContain('provon.guard.match');
    expect(sql).toContain(
      'conversation_id IN (SELECT conversation_id FROM matched_conversation_ids)',
    );
  });

  it('mints conversation summaries from aggregate rows with coerced numerics and arrays', () => {
    const conversation = conversationSummaryFromProjectionRow({
      conversation_id: 'conv_1',
      started_at: 100,
      finished_at: 200,
      duration_ms: 100,
      trace_count: '2',
      span_count: '3',
      error_span_count: '1',
      status: 'ERROR',
      primary_user_id: '',
      user_ids: '["user_1", "user_2", ""]',
      models: ['gpt-x'],
      input_tokens: 3,
      output_tokens: 4,
      reasoning_output_tokens: 0,
      cache_creation_input_tokens: null,
      cache_read_input_tokens: 0,
      total_cost_usd: 0.5,
      input_preview: 'question',
      output_preview: 'answer',
      first_ingested_at: 1,
      last_ingested_at: 2,
      updated_at: 3,
    });

    expect(conversation.span_count).toBe(3);
    expect(conversation.error_span_count).toBe(1);
    expect(conversation.total_tokens).toBe(7);
    expect(conversation.user_ids).toEqual(['user_1', 'user_2']);
    expect(conversation.models).toEqual(['gpt-x']);
    expect(conversation.primary_user_id).toBeNull();
    expect(conversation.status).toBe('ERROR');
    expect(conversation.input_preview).toBe('question');
  });

  it('mints observed user summaries with distinct conversation counts and array coercion', () => {
    const user = observedUserSummaryFromProjectionRow({
      user_id: 'user_1',
      first_seen_at: 100,
      last_seen_at: 200,
      trace_count: '3',
      conversation_count: '2',
      span_count: '9',
      error_span_count: '1',
      status: 'ERROR',
      user_hash: null,
      environments: '["prod", "", "staging"]',
      models: ['gpt-x'],
      input_tokens: 5,
      output_tokens: 6,
      reasoning_output_tokens: null,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      total_cost_usd: 0.25,
      first_ingested_at: 1,
      last_ingested_at: 2,
      updated_at: 3,
    });

    expect(user.user_id).toBe('user_1');
    expect(user.user_hash).toBeNull();
    expect(user.conversation_count).toBe(2);
    expect(user.total_tokens).toBe(11);
    expect(user.environments).toEqual(['prod', 'staging']);
    expect(user.models).toEqual(['gpt-x']);
  });

  it('mints trace summaries with guardrail hit merging, token totals and status fallback', () => {
    const trace = traceSummaryFromProjectionRow({
      trace_id: 'trace_1',
      started_at: 10,
      span_count: 2,
      error_span_count: 1,
      guardrail_hits: '{"provon.guard.pii":2}',
      input_tokens: 3,
      output_tokens: 4,
      environments: '["prod"]',
      first_ingested_at: 1,
      last_ingested_at: 2,
      updated_at: 3,
    });

    expect(trace.guardrail_hits).toEqual({ 'provon.guard.pii': 2 });
    expect(trace.total_tokens).toBe(7);
    expect(trace.status).toBe('UNSET');
    expect(trace.environments).toEqual(['prod']);
    expect(trace.error_span_count).toBe(1);
  });
});
