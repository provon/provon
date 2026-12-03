export const filterOperators = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains'] as const;

export type ObservabilityViewId = 'spans' | 'findings';
export type ObservabilityValueFormat = 'number' | 'percent' | 'duration_ms' | 'currency_usd';
export type ObservabilityFilterValueType = 'string' | 'number' | 'boolean';
export type ObservabilityFilterOperator = (typeof filterOperators)[number];
export type MetricAggregationKind = 'additive' | 'average' | 'distinct' | 'percentile' | 'ratio';

export interface MetricDefinition {
  id: string;
  label: string;
  valueFormat: ObservabilityValueFormat;
  improvementDirection: 'increase' | 'decrease' | 'neutral';
  aggregationKind: MetricAggregationKind;
}

export interface DimensionDefinition {
  id: string;
  label: string;
  cardinality?: 'low' | 'medium' | 'high';
  defaultLimit?: number;
  drilldownFilter?: string;
}

export interface FilterColumnDefinition {
  id: string;
  label: string;
  valueType: ObservabilityFilterValueType;
  operators?: ObservabilityFilterOperator[];
  /**
   * Closed-set values a UI may render as a pick list instead of a free-text
   * input. Open-ended facets (environment, provider, …) stay data-driven and
   * must not be listed here.
   */
  suggestedValues?: readonly string[];
}

export interface ViewDeclaration {
  id: ObservabilityViewId;
  label: string;
  metrics: Record<string, MetricDefinition>;
  dimensions: Record<string, DimensionDefinition>;
  filterColumns: Record<string, FilterColumnDefinition>;
}
