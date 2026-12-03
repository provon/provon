import { sql, type SQL } from 'drizzle-orm';

/**
 * Shared trace-level anchor for conversation I/O previews.
 *
 * Both the materialized rollup and the live span query must resolve a trace's
 * Input and Output to the same row, or the same trace renders differently
 * depending on which query source a deployment runs. This module is the single
 * definition they share.
 *
 * Input and Output both anchor to the newest qualifying row. Ingestion has
 * already reduced each span to its last meaningful message, so taking the last
 * row keeps both ends of a trace on the same turn: the question that was
 * actually asked, next to the answer it actually received.
 */

/** Preview columns projected onto a rollup, in storage order. */
export const TRACE_IO_ROLLUP_COLUMNS = ['input_preview', 'output_preview'] as const;

const INPUT_RANK = '__trace_input_rank';
const OUTPUT_RANK = '__trace_output_rank';
const ROOT_RANK = '__trace_root_rank';

/** Root columns projected onto a rollup, in storage order. */
const TRACE_ROOT_ROLLUP_COLUMNS = [
  ['root_span_id', 'span_id'],
  ['root_span_name', 'name'],
  ['root_span_started_at', 'start_ms'],
] as const;

/**
 * Grain the anchor is computed over.
 *
 * `span` elects a span inside one trace; `traceSummary` elects a trace inside
 * one conversation. Only the partition and recency columns differ, so both
 * grains share the selection rule rather than reimplementing it.
 */
export interface TraceIoAnchorGrain {
  partitionBy: SQL;
  /** Recency column, newest first. */
  endedAt: SQL;
  /** Deterministic tiebreaker when two rows end at the same instant. */
  tiebreak: SQL;
}

export const SPAN_IO_ANCHOR_GRAIN: TraceIoAnchorGrain = {
  partitionBy: sql`project_id, trace_id`,
  endedAt: sql`end_ms`,
  tiebreak: sql`span_id`,
};

export const CONVERSATION_SPAN_IO_ANCHOR_GRAIN: TraceIoAnchorGrain = {
  partitionBy: sql`project_id, conversation_id`,
  endedAt: sql`end_ms`,
  tiebreak: sql`span_id`,
};

export const CONVERSATION_SUMMARY_IO_ANCHOR_GRAIN: TraceIoAnchorGrain = {
  partitionBy: sql`conversation_id`,
  endedAt: sql`finished_at`,
  tiebreak: sql`trace_id`,
};

/** Window ranks that elect the anchor row for each side. */
export function traceIoAnchorRanks(grain: TraceIoAnchorGrain = SPAN_IO_ANCHOR_GRAIN): SQL {
  return sql`
    row_number() OVER (
      PARTITION BY ${grain.partitionBy}
      ORDER BY ${present(sql`input_preview`)} DESC, ${grain.endedAt} DESC, ${grain.tiebreak} DESC
    ) AS ${sql.raw(INPUT_RANK)},
    row_number() OVER (
      PARTITION BY ${grain.partitionBy}
      ORDER BY ${present(sql`output_preview`)} DESC, ${grain.endedAt} DESC, ${grain.tiebreak} DESC
    ) AS ${sql.raw(OUTPUT_RANK)}
  `;
}

/** Rollup expressions that read the elected anchor row's preview columns. */
export function traceIoAnchorRollups(): SQL {
  return sql.join(
    [anchored(INPUT_RANK, 'input_preview'), anchored(OUTPUT_RANK, 'output_preview')],
    sql`,
        `,
  );
}

/** Pass-through of the rollup columns for an outer projection. */
export function traceIoAnchorColumns(): SQL {
  return sql.join(
    TRACE_IO_ROLLUP_COLUMNS.map((column) => sql.raw(column)),
    sql`,
      `,
  );
}

/**
 * Window rank that elects the row describing a trace's root span.
 *
 * A trace may hold more than one root — a gateway trace spanning several
 * requests has one per request until its synthesizing root is written, and
 * partially ingested traces can too. Electing the root once and reading every
 * root column off that single row keeps identity, name and start describing the
 * same span; taking each column with its own aggregate lets them come from
 * different spans. Earliest start wins, with span id breaking ties so the choice
 * is deterministic across re-materializations.
 */
export function traceRootRanks(): SQL {
  return sql`
    row_number() OVER (
      PARTITION BY project_id, trace_id
      ORDER BY CASE WHEN is_root_span THEN 0 ELSE 1 END, start_ms ASC, span_id ASC
    ) AS ${sql.raw(ROOT_RANK)}
  `;
}

/** Rollup expressions that read the elected root row's columns. */
export function traceRootRollups(): SQL {
  return sql.join(
    TRACE_ROOT_ROLLUP_COLUMNS.map(([alias, column]) => rootAnchored(alias, column)),
    sql`,
        `,
  );
}

/**
 * Reads a column off the elected root row, yielding NULL when the trace has no
 * root span at all so the projection's existing fallbacks still apply.
 */
function rootAnchored(alias: string, column: string): SQL {
  return sql`max(CASE WHEN ${sql.raw(ROOT_RANK)} = 1 AND is_root_span THEN ${sql.raw(column)} ELSE NULL END) AS ${sql.raw(alias)}`;
}

function anchored(rank: string, column: string): SQL {
  const identifier = sql.raw(column);
  return sql`max(CASE WHEN ${sql.raw(rank)} = 1 THEN ${identifier} ELSE NULL END) AS ${identifier}`;
}

function present(column: SQL): SQL {
  return sql`CASE WHEN ${column} IS NOT NULL AND ${column} != '' THEN 1 ELSE 0 END`;
}
