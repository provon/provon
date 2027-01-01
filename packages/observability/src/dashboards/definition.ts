import { filterOperators } from '../views/definition.js';
import type {
  DimensionDefinition as ObservabilityDimensionDefinition,
  FilterColumnDefinition as ObservabilityFilterColumnDefinition,
  MetricDefinition as ObservabilityMetricDefinition,
  ObservabilityFilterOperator,
  ObservabilityFilterValueType,
  ObservabilityViewId,
  ViewDeclaration as ObservabilityViewDeclaration,
} from '../views/definition.js';
import type {
  sortDirections,
  timeBuckets,
  widgetQueryShapes,
  widgetSeriesLayouts,
  widgetDisplays,
} from './constants.js';

export {
  sortDirections,
  timeBuckets,
  widgetQueryShapes,
  widgetSeriesLayouts,
  widgetDisplays,
} from './constants.js';
export { filterOperators };

export type WidgetQueryShape = (typeof widgetQueryShapes)[number];
export type WidgetDisplay = (typeof widgetDisplays)[number];
export type WidgetSeriesLayout = (typeof widgetSeriesLayouts)[number];
export type TimeBucket = (typeof timeBuckets)[number];
export type FilterOperator = ObservabilityFilterOperator;
export type SortDirection = (typeof sortDirections)[number];
export type DashboardViewId = ObservabilityViewId;
export type FilterValueType = ObservabilityFilterValueType;
export type MetricDefinition = ObservabilityMetricDefinition;
export type DimensionDefinition = ObservabilityDimensionDefinition;
export type FilterColumnDefinition = ObservabilityFilterColumnDefinition;
export type ViewDeclaration = Omit<ObservabilityViewDeclaration, 'id'> & { id: DashboardViewId };

export interface MetricFilter {
  column: string;
  operator: FilterOperator;
  value: string | number | boolean | null;
}

export interface WidgetSortDefinition {
  field: 'metric_value' | 'dimension' | 'time';
  direction: SortDirection;
}

export interface QueryDefinition {
  view: DashboardViewId;
  shape: WidgetQueryShape;
  metric: string;
  additionalMetrics?: string[];
  dimensions?: string[];
  timeBucket?: TimeBucket;
  autoTimeBucket?: true;
  /** Bucket individual span timestamps, even when trace summaries are available. */
  timeBasis?: 'span_start';
  filters?: MetricFilter[];
  limit?: number;
  sort?: WidgetSortDefinition;
}

export interface WidgetBase {
  id: string;
  title: string;
  layout: WidgetLayoutDefinition;
}

export interface QueryWidgetConfig {
  query: QueryDefinition;
  presentation: WidgetPresentationDefinition;
}

export interface QueryWidgetDefinition extends WidgetBase {
  kind: 'query';
  config: QueryWidgetConfig;
}

export type WidgetDefinition = QueryWidgetDefinition;

export type DashboardWidgetColumnSpan = 2 | 3 | 4 | 5 | 6 | 8 | 12;
export type DashboardWidgetRowSpan = 1 | 2 | 3;

export interface WidgetLayoutDefinition {
  columnSpan: DashboardWidgetColumnSpan;
  rowSpan: DashboardWidgetRowSpan;
}

export interface WidgetPresentationDefinition {
  display: WidgetDisplay;
  icon?: WidgetIconDefinition;
  /** Only area/bar; grouped series default to stacked, otherwise overlap. */
  seriesLayout?: WidgetSeriesLayout;
  timeZone?: 'UTC';
  distribution?: {
    shareTitle?: string;
    trendTitle?: string;
    totalLabel?: string;
    remainderLabel?: string;
  };
  /** Required for radial; rejected for other displays. */
  goal?: WidgetGoalDefinition;
}

export interface WidgetIconDefinition {
  url: string;
}

export interface WidgetGoalDefinition {
  target: number;
  label?: string;
}

export interface DashboardDefinition {
  widgets: WidgetDefinition[];
}

export interface ProjectDashboard {
  id: string;
  name: string;
  description: string;
  definition: DashboardDefinition;
  createdAt: number;
  updatedAt: number;
}

export interface DashboardSummary {
  id: string;
  name: string;
  description: string;
  widgetCount: number;
  createdAt: number;
  updatedAt: number;
  isDefault: boolean;
}

export interface ProjectDashboardList {
  dashboards: DashboardSummary[];
  defaultDashboardId: string | null;
}

export interface ProjectDashboardOverview extends ProjectDashboardList {
  dashboard: ProjectDashboard | null;
}

export interface CreateProjectDashboardRequest {
  name?: string;
  description?: string;
  definition?: DashboardDefinition;
  sourceDashboardId?: string;
  setDefault?: boolean;
}

export interface UpdateProjectDashboardRequest {
  name?: string;
  description?: string;
  definition?: DashboardDefinition;
}

export interface DashboardWidgetTrend {
  currentValue: number;
  priorValue: number;
  absoluteDelta: number;
  percentDelta: number | null;
  direction: 'up' | 'down' | 'flat';
  isGood: boolean | null;
}

export interface DashboardWidgetQueryResult {
  rows: Record<string, unknown>[];
  secondaryRows?: Record<string, unknown>[];
  timeBucket?: TimeBucket;
  trend?: DashboardWidgetTrend | null;
}
