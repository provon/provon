import { describe, expect, it, vi } from 'vitest';
import type { DashboardQueryWidgetDefinition } from '@provon/observability/dashboards/query-service';
import {
  compileWidgetBatchSql,
  executeWidgetBatch,
  type DashboardWidgetBatchUnit,
} from './dashboard-widget-batch.js';
import { compileWidgetSql } from './dashboard-query-compiler.js';
import type { TelemetryQueryExecutor } from '../../sql/query-executor.js';

const PROJECT_ID = 'project_1';

function breakdownWidget(id: string): DashboardQueryWidgetDefinition {
  return {
    id,
    title: id,
    query: { view: 'spans', shape: 'breakdown', metric: 'total_traces', dimensions: ['agent'] },
  };
}

/** `unique_agents` exists only on the span fact table, so this widget falls back to spans. */
function spansOnlyWidget(id: string): DashboardQueryWidgetDefinition {
  return {
    id,
    title: id,
    query: { view: 'spans', shape: 'breakdown', metric: 'unique_agents', dimensions: ['agent'] },
  };
}

function units(): DashboardWidgetBatchUnit[] {
  return [
    { key: 'w0', widget: breakdownWidget('agents'), startMs: 1_000, endMs: 2_000 },
    { key: 'w1:prior', widget: breakdownWidget('agents'), startMs: 0, endMs: 1_000 },
  ];
}

describe('compileWidgetBatchSql', () => {
  it('tags each widget branch with its unit key and keeps one global placeholder sequence', () => {
    const [compiled] = compileWidgetBatchSql(PROJECT_ID, units());

    expect(compiled).toBeDefined();
    expect(compiled!.sql.match(/UNION ALL/g)).toHaveLength(1);
    expect(compiled!.sql).toContain(`'w0' AS unit_key`);
    expect(compiled!.sql).toContain(`'w1:prior' AS unit_key`);
    // The envelope must stay inside the warehouse's narrow DuckDB function set.
    expect(compiled!.sql).toContain('CAST(t.dimension_0_key AS VARCHAR) AS dim_0');
    expect(compiled!.sql).toContain('CAST(t.metric_value AS DOUBLE) AS metric_value');
    expect(compiled!.sql).not.toContain('to_json');

    const [current, prior] = units();
    const currentSql = compileWidgetSql(
      PROJECT_ID,
      current!.startMs,
      current!.endMs,
      current!.widget,
    );
    const priorSql = compileWidgetSql(PROJECT_ID, prior!.startMs, prior!.endMs, prior!.widget);
    expect(compiled!.params).toEqual([...currentSql.params, ...priorSql.params]);

    // The union must keep one global placeholder sequence: every param used
    // exactly once in the numbering, with no branch restarting at $1.
    const placeholders = [...compiled!.sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]));
    expect(new Set(placeholders).size).toBe(compiled!.params.length);
    expect(Math.max(...placeholders)).toBe(compiled!.params.length);
  });

  it('pads the envelope so branches with different shapes still union', () => {
    const [compiled] = compileWidgetBatchSql(PROJECT_ID, [
      { key: 'w0', widget: breakdownWidget('agents'), startMs: 1_000, endMs: 2_000 },
      {
        key: 'w1',
        widget: {
          id: 'traffic',
          title: 'traffic',
          query: { view: 'spans', shape: 'timeseries', metric: 'total_traces', timeBucket: 'hour' },
        },
        startMs: 1_000,
        endMs: 2_000,
      },
    ]);

    // The series branch has no dimension, so its slot is a typed NULL.
    expect(compiled!.sql).toContain('CAST(t.time_key AS BIGINT) AS time_key');
    expect(compiled!.sql).toContain('CAST(NULL AS VARCHAR) AS dim_0');
    expect(compiled!.sql).toContain('CAST(NULL AS BIGINT) AS time_key');
  });

  it('keeps summary-backed and span-backed widgets in separate statements', () => {
    const statements = compileWidgetBatchSql(
      PROJECT_ID,
      [
        { key: 'w0', widget: breakdownWidget('summary'), startMs: 1_000, endMs: 2_000 },
        { key: 'w1', widget: spansOnlyWidget('spans'), startMs: 1_000, endMs: 2_000 },
      ],
      { readModel: 'summaries' },
    );

    // Mixing both tables in one statement lets a missing summary table mask the
    // span-backed widget's rows, so they must be executed independently.
    expect(statements).toHaveLength(2);
    expect(statements[0]!.sql).toContain('trace_summaries');
    expect(statements[0]!.sql).not.toContain(`'w1' AS unit_key`);
    expect(statements[1]!.sql).not.toContain('trace_summaries');
    expect(statements[1]!.sql).toContain(`'w1' AS unit_key`);
  });

  it('returns no statements when there is nothing to batch', () => {
    expect(compileWidgetBatchSql(PROJECT_ID, [])).toEqual([]);
  });
});

describe('executeWidgetBatch', () => {
  it('groups envelope rows by unit and restores each widget result shape', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>() {
        return {
          rows: [
            { unit_key: 'w0', time_key: null, dim_0: 'planner', metric_value: 3 },
            { unit_key: 'w0', time_key: null, dim_0: 'writer', metric_value: 2 },
            { unit_key: 'w1:prior', time_key: null, dim_0: 'planner', metric_value: 1 },
          ] as T[],
        };
      },
    };

    const rows = await executeWidgetBatch(executor, PROJECT_ID, units());

    expect(rows.get('w0')).toEqual([
      { dimension_0_key: 'planner', metric_value: 3 },
      { dimension_0_key: 'writer', metric_value: 2 },
    ]);
    expect(rows.get('w1:prior')).toEqual([{ dimension_0_key: 'planner', metric_value: 1 }]);
  });

  it('restores the time key for series widgets', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>() {
        return { rows: [{ unit_key: 'w0', time_key: 1_000, metric_value: 7 }] as T[] };
      },
    };

    const rows = await executeWidgetBatch(executor, PROJECT_ID, [
      {
        key: 'w0',
        widget: {
          id: 'traffic',
          title: 'traffic',
          query: { view: 'spans', shape: 'timeseries', metric: 'total_traces', timeBucket: 'hour' },
        },
        startMs: 1_000,
        endMs: 2_000,
      },
      { key: 'w1', widget: breakdownWidget('agents'), startMs: 2_000, endMs: 3_000 },
    ]);

    expect(rows.get('w0')).toEqual([{ time_key: 1_000, metric_value: 7 }]);
  });

  it('keeps span-backed widgets populated when the summary table is masked to empty rows', async () => {
    const executor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>(query) {
        // Simulates the deployment's missing-table tolerance, which returns an
        // empty row set for the whole statement that referenced the table.
        if (query.sql.includes('trace_summaries')) return { rows: [] as T[] };
        return {
          rows: [{ unit_key: 'w1', time_key: null, dim_0: null, metric_value: 2 }] as T[],
        };
      },
    };

    const rows = await executeWidgetBatch(
      executor,
      PROJECT_ID,
      [
        { key: 'w0', widget: breakdownWidget('summary'), startMs: 1_000, endMs: 2_000 },
        { key: 'w1', widget: spansOnlyWidget('spans'), startMs: 1_000, endMs: 2_000 },
      ],
      {},
      { readModel: 'summaries' },
    );

    expect(rows.get('w0')).toBeUndefined();
    expect(rows.get('w1')).toEqual([{ dimension_0_key: null, metric_value: 2 }]);
  });

  it('splits large batches into bounded statements', async () => {
    const statements: number[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>(query) {
        statements.push(query.sql.split('UNION ALL').length);
        return { rows: [] as T[] };
      },
    };

    const many = Array.from({ length: 17 }, (_, index) => ({
      key: `w${index}`,
      widget: breakdownWidget(`widget_${index}`),
      startMs: 1_000,
      endMs: 2_000,
    }));

    await executeWidgetBatch(executor, PROJECT_ID, many);

    expect(statements).toEqual([16, 1]);
  });

  it('does not cool down batching when the request was cancelled', async () => {
    vi.resetModules();
    const fresh = await import('./dashboard-widget-batch.js');
    let calls = 0;
    const aborting: TelemetryQueryExecutor = {
      async execute() {
        calls += 1;
        throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
      },
    };

    await expect(fresh.executeWidgetBatch(aborting, PROJECT_ID, units())).rejects.toThrow(
      /aborted/,
    );

    // A cancelled load must not disable batching for unrelated later loads.
    const working: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>() {
        calls += 1;
        return { rows: [] as T[] };
      },
    };
    await fresh.executeWidgetBatch(working, PROJECT_ID, units());
    expect(calls).toBe(2);
  });

  it('stops attempting batches for a cooldown after the backend rejects one', async () => {
    vi.resetModules();
    const fresh = await import('./dashboard-widget-batch.js');
    let calls = 0;
    const executor: TelemetryQueryExecutor = {
      async execute<T = Record<string, unknown>>() {
        calls += 1;
        void (null as T);
        throw new Error('unsupported function');
      },
    };

    await expect(fresh.executeWidgetBatch(executor, PROJECT_ID, units())).rejects.toThrow(
      'unsupported function',
    );
    await expect(fresh.executeWidgetBatch(executor, PROJECT_ID, units())).rejects.toThrow(
      /cooling down/,
    );
    expect(calls).toBe(1);
  });
});
