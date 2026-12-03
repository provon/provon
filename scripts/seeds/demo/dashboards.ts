import type {
  DashboardDefinition,
  WidgetDefinition,
} from '@provon/observability/dashboards/definition';

const AI_AGENTS_COST_FILTER = {
  column: 'environment',
  operator: 'eq',
  value: 'engineering',
} as const;

const AGENT_COST_WIDGETS = [
  agentCostWidget(
    'agent-cost-claude-code',
    'Claude Code',
    'https://unpkg.com/@lobehub/icons-static-svg@1.95.1/icons/claudecode-color.svg',
  ),
  agentCostWidget(
    'agent-cost-codex',
    'Codex',
    'https://unpkg.com/@lobehub/icons-static-svg@1.95.1/icons/codex-color.svg',
  ),
  agentCostWidget('agent-cost-cowork', 'Cowork', 'https://coworker.ai/icon.svg?icon.e5c7ce82.svg'),
  agentCostWidget(
    'agent-cost-chatgpt',
    'ChatGPT',
    'https://unpkg.com/@lobehub/icons-static-svg@1.95.1/icons/openai.svg',
  ),
  agentCostWidget(
    'agent-cost-cursor',
    'Cursor',
    'https://unpkg.com/@lobehub/icons-static-svg@1.95.1/icons/cursor.svg',
  ),
  agentCostWidget(
    'agent-cost-claude',
    'Claude',
    'https://unpkg.com/@lobehub/icons-static-svg@1.95.1/icons/claude-color.svg',
  ),
] satisfies WidgetDefinition[];

export const AI_AGENTS_COST_DASHBOARD: DashboardDefinition = {
  widgets: [
    metricWidget('ai-cost-total-tokens', 'Total Tokens', 'total_tokens'),
    metricWidget('ai-cost-total-cost', 'Total Cost', 'total_cost'),
    metricWidget('ai-cost-active-users', 'Active Users', 'unique_users'),
    metricWidget('ai-cost-client-count', 'AI Clients', 'unique_agents'),
    ...AGENT_COST_WIDGETS,
    {
      id: 'ai-cost-tokens-by-model',
      title: 'Tokens by model',
      kind: 'query',
      layout: { columnSpan: 6, rowSpan: 2 },
      config: {
        query: {
          view: 'spans',
          shape: 'breakdown',
          metric: 'total_tokens',
          dimensions: ['model'],
          filters: [AI_AGENTS_COST_FILTER],
          sort: { field: 'metric_value', direction: 'desc' },
          limit: 6,
        },
        presentation: { display: 'horizontal_bar' },
      },
    },
    {
      id: 'ai-cost-employee-token-share',
      title: 'Employee token share',
      kind: 'query',
      layout: { columnSpan: 6, rowSpan: 2 },
      config: {
        query: {
          view: 'spans',
          shape: 'breakdown',
          metric: 'total_tokens',
          dimensions: ['user'],
          filters: [AI_AGENTS_COST_FILTER],
          sort: { field: 'metric_value', direction: 'desc' },
          limit: 22,
        },
        presentation: { display: 'table' },
      },
    },
    {
      id: 'ai-cost-trend',
      title: 'Daily cost trend',
      kind: 'query',
      layout: { columnSpan: 12, rowSpan: 2 },
      config: {
        query: {
          view: 'spans',
          shape: 'timeseries',
          metric: 'total_cost',
          timeBucket: 'day',
          filters: [AI_AGENTS_COST_FILTER],
        },
        presentation: { display: 'line' },
      },
    },
    {
      id: 'ai-cost-spend-by-model',
      title: 'Spend by Model',
      kind: 'query',
      layout: { columnSpan: 6, rowSpan: 2 },
      config: {
        query: {
          view: 'spans',
          shape: 'breakdown',
          metric: 'total_cost',
          dimensions: ['model'],
          filters: [AI_AGENTS_COST_FILTER],
          sort: { field: 'metric_value', direction: 'desc' },
          limit: 6,
        },
        presentation: { display: 'horizontal_bar' },
      },
    },
    {
      id: 'ai-cost-p95-latency',
      title: 'P95 session latency',
      kind: 'query',
      layout: { columnSpan: 3, rowSpan: 1 },
      config: {
        query: {
          view: 'spans',
          shape: 'single',
          metric: 'p95_latency',
          filters: [AI_AGENTS_COST_FILTER],
        },
        presentation: { display: 'metric' },
      },
    },
    {
      id: 'ai-cost-errors',
      title: 'Errored sessions',
      kind: 'query',
      layout: { columnSpan: 3, rowSpan: 1 },
      config: {
        query: {
          view: 'spans',
          shape: 'single',
          metric: 'error_count',
          filters: [AI_AGENTS_COST_FILTER],
        },
        presentation: { display: 'metric' },
      },
    },
  ],
};

function metricWidget(id: string, title: string, metric: string): WidgetDefinition {
  return {
    id,
    title,
    kind: 'query',
    layout: { columnSpan: 3, rowSpan: 1 },
    config: {
      query: {
        view: 'spans',
        shape: 'single',
        metric,
        filters: [AI_AGENTS_COST_FILTER],
      },
      presentation: { display: 'metric' },
    },
  };
}

function agentCostWidget(id: string, agentName: string, iconUrl: string): WidgetDefinition {
  return {
    id,
    title: agentName,
    kind: 'query',
    layout: { columnSpan: 2, rowSpan: 1 },
    config: {
      query: {
        view: 'spans',
        shape: 'single',
        metric: 'total_cost',
        filters: [
          AI_AGENTS_COST_FILTER,
          { column: 'agent_name', operator: 'eq', value: agentName },
        ],
      },
      presentation: {
        display: 'metric',
        icon: { url: iconUrl },
      },
    },
  };
}
