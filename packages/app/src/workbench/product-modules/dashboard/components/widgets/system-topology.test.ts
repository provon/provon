import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SYSTEM_TOPOLOGY_WIDGET } from '@provon/observability/dashboards/template';
import { normalizeDashboardDefinition } from '@provon/observability/dashboards/normalizer';
import { applyPageFiltersToWidgets } from '../dashboard-filter-model';
import { serializeWidgetQueries } from '../widget-config';
import SystemTopologyWidget from './SystemTopologyWidget.svelte';
import SystemTopologyWidgetEditor from '../SystemTopologyWidgetEditor.svelte';
import { formatSystemMapCount } from './system-map-model';
import { systemTopologyHref } from './system-topology-navigation';

const host = vi.hoisted(() => ({ mcp: true }));
vi.mock('$workbench/host', () => ({ workbenchHostCapabilities: host }));
vi.mock('$app/environment', () => ({ browser: false }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

const topology = {
  gatewayEnabled: true,
  guardrailMode: 'audit' as const,
  autoRouterEnabled: true,
  modelPolicyCount: 2,
  configuredProviderCount: 3,
  readyProviderCount: 2,
  traceCaptureMode: 'all' as const,
};
const pulse = { totalTraces: 1200, errorTraces: 12, guardrailTraces: 3 };

describe('system topology widget', () => {
  it('persists only title/layout and stays outside dashboard query filters', () => {
    const widget = DEFAULT_SYSTEM_TOPOLOGY_WIDGET;
    expect(normalizeDashboardDefinition({ widgets: [widget] }).widgets).toEqual([widget]);
    expect(() =>
      normalizeDashboardDefinition({ widgets: [{ ...widget, config: { query: {} } }] }),
    ).toThrow('does not accept query');
    expect(
      applyPageFiltersToWidgets(
        [widget],
        [{ column: 'environment', operator: 'eq', value: 'prod' }],
      ),
    ).toEqual([widget]);
    expect(serializeWidgetQueries([widget])).toBe('[]');
    const html = render(SystemTopologyWidgetEditor, { props: { widget } }).body;
    expect(html).toContain('Width');
    expect(html).not.toContain('Data Query');
  });

  it('keeps the original map layout and adds live status text', () => {
    const html = render(SystemTopologyWidget, {
      props: {
        projectSlug: 'demo',
        state: { status: 'ready', data: { topology, pulse }, refreshing: false },
        onRetry: vi.fn(),
      },
    }).body;
    expect(html).toContain('Your app');
    expect(html).toContain('AI Gateway');
    expect(html).toContain('Guardrails');
    expect(html).toContain('Audit');
    expect(html).toContain('2/3 ready');
    expect(html).toContain(`All · ${formatSystemMapCount(1200)} traces`);
    expect(html).toContain('MCP tools');
    expect(html).toContain(systemTopologyHref('demo', 'routing'));
    expect(html).toContain(systemTopologyHref('demo', 'mcp'));
  });

  it('hides MCP tools when the host does not expose MCP', () => {
    host.mcp = false;
    const html = render(SystemTopologyWidget, {
      props: {
        projectSlug: 'demo',
        state: {
          status: 'ready',
          data: {
            topology: { ...topology, gatewayEnabled: false, traceCaptureMode: 'filtered' },
            pulse: null,
          },
          refreshing: true,
        },
        onRetry: vi.fn(),
      },
    }).body;
    expect(html).not.toContain('MCP tools');
    expect(html).toContain('Paused');
    expect(html).toContain('Filtered');
    host.mcp = true;
  });
});
