import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { compileSqlObject } from '../sql/query-executor.js';
import { duckDbIdentifier } from '../duckdb/sql.js';
import { traceSummaryProjection } from './trace-summary-projection.js';
import {
  CONVERSATION_SUMMARY_IO_ANCHOR_GRAIN,
  SPAN_IO_ANCHOR_GRAIN,
  TRACE_IO_ROLLUP_COLUMNS,
  traceIoAnchorRanks,
  traceIoAnchorRollups,
} from './trace-summary-selection-sql.js';

const materializedProjection = () =>
  compileSqlObject(
    traceSummaryProjection({
      sourceTable: duckDbIdentifier('spans'),
      projectId: 'project_1',
      traceIdsCte: 'target_trace_ids',
      eventDate: sql`duck_event_date()`,
      arrayAggregate: 'list',
    }),
  ).sql;

describe('trace I/O anchor', () => {
  it('never resolves an excerpt by dictionary order', () => {
    const projection = materializedProjection();

    expect(projection).not.toContain('min(input_preview)');
    expect(projection).not.toContain('max(output_preview)');
  });

  it('anchors Input and Output to the same newest span so they describe one turn', () => {
    const ranks = compileSqlObject(sql`SELECT ${traceIoAnchorRanks()}`).sql;
    const orderings = [...ranks.matchAll(/ORDER BY [^)]+/g)].map((match) => match[0]);

    expect(orderings).toHaveLength(2);
    for (const ordering of orderings) {
      expect(ordering).toContain('end_ms DESC');
      expect(ordering).toContain('span_id DESC');
      expect(ordering).not.toContain('start_ms ASC');
    }
  });

  it('elects the anchor row per grain', () => {
    const spanGrain = compileSqlObject(sql`SELECT ${traceIoAnchorRanks(SPAN_IO_ANCHOR_GRAIN)}`).sql;
    const conversationGrain = compileSqlObject(
      sql`SELECT ${traceIoAnchorRanks(CONVERSATION_SUMMARY_IO_ANCHOR_GRAIN)}`,
    ).sql;

    expect(spanGrain).toContain('PARTITION BY project_id, trace_id');
    expect(conversationGrain).toContain('PARTITION BY conversation_id');
    expect(conversationGrain).toContain('finished_at DESC');
    expect(conversationGrain).toContain('trace_id DESC');
  });

  it('projects every preview column from the elected row', () => {
    const rollups = compileSqlObject(sql`SELECT ${traceIoAnchorRollups()}`).sql;

    expect(rollups).toContain('__trace_input_rank = 1');
    expect(rollups).toContain('__trace_output_rank = 1');
    for (const column of TRACE_IO_ROLLUP_COLUMNS) {
      expect(rollups).toContain(`THEN ${column} ELSE NULL END) AS ${column}`);
    }
    expect(materializedProjection()).toContain('ranked_trace_spans');
  });

  it('prefers a row that actually carries an excerpt', () => {
    const ranks = compileSqlObject(sql`SELECT ${traceIoAnchorRanks()}`).sql;

    expect(ranks).toContain(
      "CASE WHEN input_preview IS NOT NULL AND input_preview != '' THEN 1 ELSE 0 END DESC",
    );
    expect(ranks).toContain(
      "CASE WHEN output_preview IS NOT NULL AND output_preview != '' THEN 1 ELSE 0 END DESC",
    );
  });
});
