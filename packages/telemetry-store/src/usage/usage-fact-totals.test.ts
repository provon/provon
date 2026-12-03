import { describe, expect, it } from 'vitest';
import type { TelemetryQueryExecutor } from '../sql/query-executor.js';
import { queryRawUsageFactDailyTotals } from './usage-fact-totals.js';

describe('queryRawUsageFactDailyTotals', () => {
  it('groups by organization, project, meter and day over the requested window', async () => {
    let sqlText = '';
    let params: unknown[] = [];
    const executor: TelemetryQueryExecutor = {
      async execute(query) {
        sqlText = query.sql;
        params = query.params;
        return {
          rows: [
            {
              organization_id: 'org_1',
              project_id: 'p',
              meter: 'model_tokens',
              day_start_ms: Date.UTC(2026, 0, 15),
              units: 10n,
              input_tokens: 5,
              cache_read_input_tokens: 2,
              cache_creation_input_tokens: null,
              output_tokens: '3',
              reasoning_output_tokens: 0,
            },
          ],
        };
      },
    };

    const totals = await queryRawUsageFactDailyTotals(executor, 'org_1.usage_facts', {
      organizationId: 'org_1',
      startDay: '2026-01-01',
      endDay: '2026-02-01',
    });

    expect(sqlText).toContain('FROM "org_1"."usage_facts"');
    expect(sqlText).toContain(
      'GROUP BY organization_id, project_id, meter, occurred_at - (occurred_at % 86400000)',
    );
    expect(sqlText).not.toContain('event_date');
    expect(sqlText).toContain('organization_id =');
    expect(sqlText).toContain('occurred_at >=');
    expect(sqlText).toContain('occurred_at <');
    expect(params).toEqual(['org_1', Date.UTC(2026, 0, 1), Date.UTC(2026, 1, 2)]);
    expect(totals[0]).toEqual({
      organizationId: 'org_1',
      projectId: 'p',
      meter: 'model_tokens',
      day: '2026-01-15',
      units: 10,
      inputTokens: 5,
      cacheReadInputTokens: 2,
      cacheCreationInputTokens: null,
      outputTokens: 3,
      reasoningTokens: 0,
    });
  });

  it('runs unfiltered without a WHERE clause', async () => {
    let sqlText = '';
    await queryRawUsageFactDailyTotals(
      {
        async execute(query) {
          sqlText = query.sql;
          return { rows: [] };
        },
      },
      'usage_facts',
    );
    expect(sqlText).not.toContain('WHERE');
  });
});
