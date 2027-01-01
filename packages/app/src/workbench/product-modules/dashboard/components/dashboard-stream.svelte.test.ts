import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryWidgetDefinition } from '@provon/observability/dashboards/definition';

const apiMocks = vi.hoisted(() => ({
  streamDashboard: vi.fn(),
}));

vi.mock('$lib/api/browser-client', () => ({
  apiClient: {
    withProject: vi.fn(() => ({})),
  },
}));

vi.mock('$lib/api/dashboard', () => ({
  streamDashboard: apiMocks.streamDashboard,
}));

import { createDashboardStream } from './dashboard-stream.svelte';

beforeEach(() => {
  apiMocks.streamDashboard.mockReset();
});

describe('dashboard stream', () => {
  it('does not issue requests when no query widgets remain', async () => {
    const stream = createDashboardStream();
    await stream.load('project_1', '24h', []);
    expect(apiMocks.streamDashboard).not.toHaveBeenCalled();
    expect(stream.streamStatus.active).toBe(false);
  });
  it('shows an error when a chart request ends before sending any data', async () => {
    const stream = createDashboardStream();
    const widget: QueryWidgetDefinition = {
      id: 'usage',
      title: 'Usage',
      kind: 'query',
      layout: { columnSpan: 12, rowSpan: 2 },
      config: {
        query: { view: 'spans', shape: 'timeseries', metric: 'input_tokens', timeBucket: 'hour' },
        presentation: { display: 'bar' },
      },
    };
    apiMocks.streamDashboard.mockResolvedValue(new Response('event: init\ndata: {}\n\n'));
    await stream.load('project_1', '24h', [widget], { clearPrevious: true });
    expect(stream.widgetData[widget.id]?.status).toBe('error');
    expect(stream.streamStatus.active).toBe(false);
  });
  it('returns empty widget data without issuing a request when queries are disabled', async () => {
    const stream = createDashboardStream();
    const widget: QueryWidgetDefinition = {
      id: 'widget_total_traces',
      title: 'Total traces',
      kind: 'query',
      layout: { columnSpan: 3, rowSpan: 1 },
      config: {
        query: { view: 'spans', shape: 'single', metric: 'total_traces' },
        presentation: { display: 'metric' },
      },
    };

    await stream.load('project_1', '24h', [widget], { enabled: false });

    expect(apiMocks.streamDashboard).not.toHaveBeenCalled();
    expect(stream.streamStatus.active).toBe(false);
    expect(stream.widgetData[widget.id]).toEqual({
      status: 'success',
      rows: [],
      trend: null,
    });
  });
});
