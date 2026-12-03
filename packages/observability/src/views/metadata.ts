import type {
  FilterColumnDefinition,
  MetricDefinition,
  ObservabilityFilterValueType,
  ObservabilityValueFormat,
  ViewDeclaration,
} from './definition.js';

export type ObservabilityFieldCardinality = 'low' | 'medium' | 'high';

export interface MetricRegistryEntry extends MetricDefinition {
  description?: string;
}

export interface DimensionRegistryEntry {
  id: string;
  label: string;
  description?: string;
  valueType?: ObservabilityFilterValueType;
  cardinality?: ObservabilityFieldCardinality;
  defaultLimit?: number;
  drilldownFilter?: string;
}

export interface FilterRegistryEntry extends FilterColumnDefinition {
  description?: string;
  cardinality?: ObservabilityFieldCardinality;
  isFacet?: boolean;
}

export interface ObservabilityViewDeclaration extends Omit<
  ViewDeclaration,
  'metrics' | 'dimensions' | 'filterColumns'
> {
  metrics: Record<string, MetricRegistryEntry>;
  dimensions: Record<string, DimensionRegistryEntry>;
  filterColumns: Record<string, FilterRegistryEntry>;
}

export function toDashboardViewDeclaration(view: ObservabilityViewDeclaration): ViewDeclaration {
  return {
    id: view.id,
    label: view.label,
    metrics: Object.fromEntries(
      Object.entries(view.metrics).map(([id, metric]) => [
        id,
        {
          id: metric.id,
          label: metric.label,
          valueFormat: metric.valueFormat as ObservabilityValueFormat,
          improvementDirection: metric.improvementDirection,
          aggregationKind: metric.aggregationKind,
        },
      ]),
    ),
    dimensions: Object.fromEntries(
      Object.entries(view.dimensions).map(([id, dimension]) => [
        id,
        {
          id: dimension.id,
          label: dimension.label,
          cardinality: dimension.cardinality,
          defaultLimit: dimension.defaultLimit,
          drilldownFilter: dimension.drilldownFilter,
        },
      ]),
    ),
    filterColumns: Object.fromEntries(
      Object.entries(view.filterColumns).map(([id, filter]) => [
        id,
        {
          id: filter.id,
          label: filter.label,
          valueType: filter.valueType,
          operators: filter.operators,
          ...(filter.suggestedValues ? { suggestedValues: [...filter.suggestedValues] } : {}),
        },
      ]),
    ),
  };
}
