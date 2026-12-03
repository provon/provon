import { describe, expect, it } from 'vitest';
import { traceIssueSummaries } from './trace-issue-model';

describe('trace issue counts', () => {
  it('reads server counts that are independent of the bucket series', () => {
    expect(
      traceIssueSummaries({
        start_ms: 0,
        end_ms: 100,
        bucket_ms: 50,
        buckets: [
          { bucket_start_ms: 0, trace_count: 80, error_trace_count: 12 },
          { bucket_start_ms: 50, trace_count: 41, error_trace_count: 5 },
        ],
        issue_counts: { all: 121, errors: 17, guardrails: 4 },
      }),
    ).toEqual([
      { id: 'all', shortLabel: 'All', count: 121 },
      { id: 'errors', shortLabel: 'Errors', count: 17 },
      { id: 'guardrails', shortLabel: 'Guardrails', count: 4 },
    ]);
    expect(traceIssueSummaries(null).every((issue) => issue.count === undefined)).toBe(true);
  });
});
