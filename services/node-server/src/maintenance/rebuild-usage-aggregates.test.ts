import { describe, expect, it } from 'vitest';
import { parseArgs } from './rebuild-usage-aggregates.js';

describe('parseArgs (usage-aggregate rebuild CLI)', () => {
  it('parses the org and day range and defaults the anchor to the natural month of startDay', () => {
    expect(
      parseArgs([
        '--organization-id',
        'org_1',
        '--start-day',
        '2026-01-01',
        '--end-day',
        '2026-01-31',
      ]),
    ).toEqual({
      organizationId: 'org_1',
      startDay: '2026-01-01',
      endDay: '2026-01-31',
      periodStart: Date.UTC(2026, 0, 1),
    });
  });

  it('accepts an explicit billing-cycle anchor', () => {
    const anchor = Date.UTC(2026, 0, 15);
    expect(
      parseArgs([
        '--organization-id',
        'org_1',
        '--start-day',
        '2026-01-15',
        '--end-day',
        '2026-02-14',
        '--period-start',
        String(anchor),
      ]),
    ).toMatchObject({ periodStart: anchor });
  });

  it('rejects missing fields, malformed days, and reversed ranges', () => {
    expect(parseArgs(['--start-day', '2026-01-01', '--end-day', '2026-01-31'])).toBeNull();
    expect(
      parseArgs(['--organization-id', 'o', '--start-day', '2026-02-30', '--end-day', '2026-03-01']),
    ).toBeNull();
    expect(
      parseArgs(['--organization-id', 'o', '--start-day', '2026-02-01', '--end-day', '2026-01-01']),
    ).toBeNull();
  });
});
