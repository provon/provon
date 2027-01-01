import type { WidgetDefinition } from '@provon/observability/dashboards/definition';

/** Query details belong in configuration, not alongside every reading title. */
export function widgetHeaderPresentation(widget: WidgetDefinition, configuring = false) {
  return {
    showFilteredBadge: configuring && Boolean(widget.config.query.filters?.length),
    showQueryDescription: configuring && widget.layout.columnSpan >= 4,
  };
}
