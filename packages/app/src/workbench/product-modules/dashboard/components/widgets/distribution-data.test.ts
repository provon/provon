import { describe, expect, it } from 'vitest';
import { agentDisplayLabel } from '@provon/agent-catalog';
import { distributionRows } from './distribution-data';

const start = Date.UTC(2027, 0, 1);
const day = 86_400_000;

describe('dashboard distribution data', () => {
  it('uses the same shares and trend, including groups outside the top results', () => {
    const { share, trend } = distributionRows(
      [
        { time_key: start, group_key: 'Agent A', metric_value: 4 },
        { time_key: start, group_key: 'Agent B', metric_value: 1 },
        { time_key: start + day, group_key: 'Agent B', metric_value: 2 },
      ],
      [
        { time_key: start, metric_value: 7 },
        { time_key: start + day, metric_value: 2 },
        { time_key: start + 2 * day, metric_value: 0 },
      ],
      'Other agents',
    );
    expect(share).toEqual([
      { group_key: 'Agent A', metric_value: 4 },
      { group_key: 'Agent B', metric_value: 3 },
      { group_key: 'Other agents', metric_value: 2 },
    ]);
    expect(trend.reduce((sum, row) => sum + Number(row.metric_value), 0)).toBe(9);
    expect(trend).toContainEqual({
      time_key: start + 2 * day,
      group_key: 'Agent A',
      metric_value: 0,
    });
  });

  it('merges telemetry service aliases that resolve to the same agent label', () => {
    const { share, trend } = distributionRows(
      [
        { time_key: start, group_key: 'codex', metric_value: 2 },
        { time_key: start, group_key: 'Codex', metric_value: 3 },
      ],
      [{ time_key: start, metric_value: 5 }],
      'Other',
      (value) => agentDisplayLabel(value) ?? value,
    );
    expect(share).toEqual([{ group_key: 'Codex', metric_value: 5 }]);
    expect(trend).toContainEqual({ time_key: start, group_key: 'Codex', metric_value: 5 });
  });
});
