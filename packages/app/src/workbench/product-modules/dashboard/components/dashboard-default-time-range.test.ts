import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  configuredDashboardDefaultTimeRange,
  dashboardTimeRangeOptions,
  resolveDashboardDefaultTimeRange,
} from './dashboard-default-time-range';

afterEach(() => vi.unstubAllGlobals());

describe('dashboard default time range configuration', () => {
  it.each([undefined, '', '  '])(
    'defaults an unconfigured range to the recent window: %j',
    (value) => {
      expect(resolveDashboardDefaultTimeRange(value)).toBe('24h');
    },
  );
  it.each(['all', '7d', '24h'])('accepts a supported initial range: %s', (value) => {
    expect(resolveDashboardDefaultTimeRange(` ${value} `)).toBe(value);
  });
  it.each(['forever', 'bad', '999y', '1-2'])('rejects unsupported configuration: %s', (value) => {
    expect(() => resolveDashboardDefaultTimeRange(value)).toThrow(
      /PROVON_DASHBOARD_DEFAULT_TIME_RANGE/,
    );
  });
  it('reads the injected range independently of API routing', () => {
    expect(configuredDashboardDefaultTimeRange()).toBe('24h');
    vi.stubGlobal('__PROVON_DASHBOARD_DEFAULT_TIME_RANGE__', 'all');
    vi.stubGlobal('__PROVON_API_ORIGIN__', 'https://api.example.test');
    expect(configuredDashboardDefaultTimeRange()).toBe('all');
    expect(dashboardTimeRangeOptions('all')[0]).toEqual({
      value: 'all',
      label: 'All time',
      shortLabel: 'All',
    });
    expect(dashboardTimeRangeOptions('24h').some((option) => option.value === 'all')).toBe(false);
  });
});
