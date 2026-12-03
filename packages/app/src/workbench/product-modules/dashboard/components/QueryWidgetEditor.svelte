<script lang="ts">
  import Plus from '@lucide/svelte/icons/plus';
  import Trash from '@lucide/svelte/icons/trash';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import * as Select from '$lib/components/ui/select';
  import {
    INSPECTOR_CONTROL_CLASS,
    INSPECTOR_FIELD_CLASS,
    INSPECTOR_INPUT_CLASS,
    INSPECTOR_LABEL_CLASS,
    INSPECTOR_SECTION_CLASS,
    INSPECTOR_SECTION_TITLE_CLASS,
  } from '$lib/components/ui/inspector-tokens';
  import type {
    DashboardViewId,
    MetricFilter,
    QueryWidgetDefinition,
  } from '@provon/observability/dashboards/definition';
  import {
    dashboardWidgetColumnSpans,
    dashboardWidgetRowSpans,
  } from '@provon/observability/dashboards/layout';
  import {
    formatDashboardWidgetColumnSpan,
    formatDashboardWidgetRowSpan,
  } from './dashboard-layout';
  import {
    compatibleDisplayOptions,
    dimensionOptionsForView,
    displayOptions,
    filterColumnValueType,
    filterColumnOptionsForView,
    filterOperatorsForColumn,
    metricIsAdditive,
    metricOptionsForView,
    setWidgetMetric,
    setWidgetView,
    sortOptions,
    setWidgetDimension,
    setWidgetDisplay,
    timeBucketOptions,
    widgetDimension,
    widgetFilters,
  } from './widget-config';

  let { widget = $bindable() } = $props<{ widget: QueryWidgetDefinition }>();

  const fieldClass = INSPECTOR_FIELD_CLASS;
  const labelClass = INSPECTOR_LABEL_CLASS;
  const controlClass = INSPECTOR_CONTROL_CLASS;
  const inputClass = INSPECTOR_INPUT_CLASS;
  const sectionClass = INSPECTOR_SECTION_CLASS;
  const sectionTitleClass = INSPECTOR_SECTION_TITLE_CLASS;
  const operatorControlClass =
    '!h-8 min-h-8 w-full justify-center rounded-md px-1.5 text-label shadow-none';

  function addFilter() {
    const view = widget.config.query.view;
    const firstColumn = filterColumnOptionsForView(view)[0]?.value;
    widget.config.query.filters = [
      ...widgetFilters(widget),
      { column: firstColumn ?? 'name', operator: 'eq', value: '' },
    ];
  }

  function updateFilterColumn(filter: MetricFilter, column: string) {
    const view = widget.config.query.view;
    filter.column = column;
    const operators = filterOperatorsForColumn(column, view);
    filter.operator = operators[0]?.value ?? 'eq';
    const valueType = filterColumnValueType(column, view);
    filter.value = valueType === 'boolean' ? true : valueType === 'number' ? 0 : '';
  }

  function updateFilterValue(filter: MetricFilter, value: string | boolean) {
    const valueType = filterColumnValueType(filter.column, widget.config.query.view);
    filter.value = valueType === 'number' ? Number(value) : value;
  }

  function removeFilter(index: number) {
    widget.config.query.filters = widgetFilters(widget).filter((_, filterIndex) => filterIndex !== index);
  }

  function updateWidgetIconUrl(value: string) {
    const url = value.trim();
    if (!url) {
      delete widget.config.presentation.icon;
      return;
    }

    widget.config.presentation.icon = { url };
  }

  function updateGoalTarget(value: string) {
    const target = Number(value);
    if (!Number.isFinite(target) || target <= 0) return;
    widget.config.presentation.goal = {
      target,
      label: widget.config.presentation.goal?.label ?? 'Goal',
    };
  }

  const availableDisplayOptions = $derived(compatibleDisplayOptions(widget));
  const metricOptionList = $derived(metricOptionsForView(widget.config.query.view));
  const dimensionOptionList = $derived(dimensionOptionsForView(widget.config.query.view));
  const filterColumnOptionList = $derived(filterColumnOptionsForView(widget.config.query.view));
  const availableDimensionOptions = $derived(
    dimensionOptionList.filter((option) => {
      if (widget.config.query.shape === 'breakdown' && option.value === 'none') return false;
      if (widget.config.presentation.display === 'donut' && option.cardinality !== 'low') return false;
      return true;
    }),
  );
  const additiveMetric = $derived(metricIsAdditive(widget.config.query.metric));
</script>

<div class="space-y-6">
  <section class={sectionClass} aria-labelledby="widget-appearance-title">
    <h3 id="widget-appearance-title" class={sectionTitleClass}>Appearance</h3>

    <div class={fieldClass}>
      <label class={labelClass} for="title">Title</label>
      <Input id="title" bind:value={widget.title} placeholder="E.g., Token count per model" class={inputClass} />
    </div>

    <div class={fieldClass}>
      <label class={labelClass} for="type">Display as</label>
      <Select.Root
        type="single"
        value={widget.config.presentation.display}
        onValueChange={(value) =>
          setWidgetDisplay(
            widget,
            value as Parameters<typeof setWidgetDisplay>[1],
          )}
      >
        <Select.Trigger id="type" class={controlClass}>
          {displayOptions.find((option) => option.value === widget.config.presentation.display)?.label ?? 'KPI Card'}
        </Select.Trigger>
        <Select.Content>
          {#each availableDisplayOptions as option}
            <Select.Item value={option.value}>{option.label}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>

    {#if widget.config.presentation.display === 'area' || widget.config.presentation.display === 'bar'}
      <div class={fieldClass}>
        <label class={labelClass} for="seriesLayout">Series layout</label>
        <Select.Root
          type="single"
          value={widget.config.presentation.seriesLayout ?? 'overlap'}
          onValueChange={(value) => {
            widget.config.presentation.seriesLayout = value as NonNullable<QueryWidgetDefinition['config']['presentation']['seriesLayout']>;
          }}
        >
          <Select.Trigger id="seriesLayout" class={controlClass}>
            {widget.config.presentation.seriesLayout === 'normalized'
              ? '100% Stacked'
              : widget.config.presentation.seriesLayout === 'stacked'
                ? 'Stacked'
                : 'Overlapping'}
          </Select.Trigger>
          <Select.Content>
            <Select.Item value="overlap">Overlapping</Select.Item>
            {#if additiveMetric}
              <Select.Item value="stacked">Stacked</Select.Item>
              <Select.Item value="normalized">100% Stacked</Select.Item>
            {/if}
          </Select.Content>
        </Select.Root>
      </div>
    {/if}

    {#if widget.config.presentation.display === 'radial'}
      <div class={fieldClass}>
        <label class={labelClass} for="goalTarget">Goal target</label>
        <Input
          id="goalTarget"
          type="number"
          min="0.000001"
          value={widget.config.presentation.goal?.target ?? ''}
          oninput={(event) => updateGoalTarget((event.currentTarget as HTMLInputElement).value)}
          class={inputClass}
        />
      </div>
    {/if}

    <div class="grid grid-cols-2 gap-2">
      <div class={fieldClass}>
        <label class={labelClass} for="layoutColumnSpan">Width</label>
        <Select.Root
          type="single"
          value={String(widget.layout.columnSpan)}
          onValueChange={(value) => {
            widget.layout.columnSpan = Number(value) as QueryWidgetDefinition['layout']['columnSpan'];
          }}
        >
          <Select.Trigger id="layoutColumnSpan" class={controlClass}>
            {formatDashboardWidgetColumnSpan(widget.layout.columnSpan)}
          </Select.Trigger>
          <Select.Content>
            {#each dashboardWidgetColumnSpans as columnSpan}
              <Select.Item value={String(columnSpan)}>
                {formatDashboardWidgetColumnSpan(columnSpan)}
              </Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      </div>

      <div class={fieldClass}>
        <label class={labelClass} for="layoutRowSpan">Height</label>
        <Select.Root
          type="single"
          value={String(widget.layout.rowSpan)}
          onValueChange={(value) => {
            widget.layout.rowSpan = Number(value) as QueryWidgetDefinition['layout']['rowSpan'];
          }}
        >
          <Select.Trigger id="layoutRowSpan" class={controlClass}>
            {formatDashboardWidgetRowSpan(widget.layout.rowSpan)}
          </Select.Trigger>
          <Select.Content>
            {#each dashboardWidgetRowSpans as rowSpan}
              <Select.Item value={String(rowSpan)}>
                {formatDashboardWidgetRowSpan(rowSpan)}
              </Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      </div>
    </div>

    <div class={fieldClass}>
      <label class={labelClass} for="iconUrl">Icon URL</label>
      <Input
        id="iconUrl"
        value={widget.config.presentation?.icon?.url ?? ''}
        oninput={(event) => updateWidgetIconUrl((event.currentTarget as HTMLInputElement).value)}
        placeholder="https://example.com/icon.svg"
        class={inputClass}
      />
    </div>
  </section>

  <section class={sectionClass} aria-labelledby="widget-query-title">
    <h3 id="widget-query-title" class={sectionTitleClass}>Query</h3>

    <div class={fieldClass}>
      <label class={labelClass} for="view">Data source</label>
      <Select.Root
        type="single"
        value={widget.config.query.view}
        onValueChange={(value) => setWidgetView(widget, value as DashboardViewId)}
      >
        <Select.Trigger id="view" class={controlClass}>
          {widget.config.query.view === 'findings' ? 'Diagnostic Findings' : 'Span Telemetry'}
        </Select.Trigger>
        <Select.Content>
          <Select.Item value="spans">Span Telemetry</Select.Item>
          <Select.Item value="findings">Diagnostic Findings</Select.Item>
        </Select.Content>
      </Select.Root>
    </div>

    <div class={fieldClass}>
      <label class={labelClass} for="metric">Metric</label>
      <Select.Root
        type="single"
        value={widget.config.query.metric}
        onValueChange={(value) => setWidgetMetric(widget, value)}
      >
        <Select.Trigger id="metric" class={controlClass}>
          {metricOptionList.find((option) => option.value === widget.config.query.metric)?.label ?? 'Total Traces'}
        </Select.Trigger>
        <Select.Content>
          {#each metricOptionList as option}
            <Select.Item value={option.value}>{option.label}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>

    {#if widget.config.query.shape !== 'single'}
      <div class={fieldClass}>
        <label class={labelClass} for="dimension">Primary dimension</label>
        <Select.Root
          type="single"
          value={widgetDimension(widget) ?? 'none'}
          onValueChange={(value) => setWidgetDimension(widget, value)}
        >
          <Select.Trigger id="dimension" class={controlClass}>
            {dimensionOptionList.find((option) => option.value === (widgetDimension(widget) ?? 'none'))?.label ?? 'No Grouping'}
          </Select.Trigger>
          <Select.Content>
            {#each availableDimensionOptions as option}
              <Select.Item value={option.value}>{option.label}</Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      </div>

      {#if widget.config.presentation.display !== 'donut'}
        <div class={fieldClass}>
          <label class={labelClass} for="dimension2">Secondary dimension</label>
          <Select.Root
            type="single"
            value={widgetDimension(widget, 1) ?? 'none'}
            onValueChange={(value) => setWidgetDimension(widget, value, 1)}
          >
            <Select.Trigger id="dimension2" class={controlClass}>
              {dimensionOptionList.find((option) => option.value === (widgetDimension(widget, 1) ?? 'none'))?.label ?? 'No Grouping'}
            </Select.Trigger>
            <Select.Content>
              {#each availableDimensionOptions as option}
                <Select.Item value={option.value}>{option.label}</Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </div>
      {/if}
    {/if}

    {#if widget.config.query.shape === 'timeseries'}
      <div class={fieldClass}>
        <label class={labelClass} for="timeBucket">Time bucket</label>
        <Select.Root
          type="single"
          value={widget.config.query.timeBucket ?? 'day'}
          onValueChange={(value) => {
            widget.config.query.timeBucket = value as NonNullable<QueryWidgetDefinition['config']['query']['timeBucket']>;
          }}
        >
          <Select.Trigger id="timeBucket" class={controlClass}>
            {timeBucketOptions.find((option) => option.value === (widget.config.query.timeBucket ?? 'day'))?.label ?? 'Daily'}
          </Select.Trigger>
          <Select.Content>
            {#each timeBucketOptions as option}
              <Select.Item value={option.value}>{option.label}</Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      </div>
    {/if}
  </section>

  <section class={sectionClass} aria-labelledby="widget-results-title">
    <h3 id="widget-results-title" class={sectionTitleClass}>Results</h3>

    <div class="grid grid-cols-3 gap-2">
      <div class={fieldClass}>
        <label class={labelClass} for="limit">Limit</label>
        <Input
          id="limit"
          type="number"
          min="1"
          max="1000"
          value={widget.config.query.limit ?? ''}
          oninput={(event) => {
            const value = Number((event.currentTarget as HTMLInputElement).value);
            widget.config.query.limit = Number.isFinite(value) && value > 0 ? value : undefined;
          }}
          placeholder="Default"
          class={inputClass}
        />
      </div>

      <div class={fieldClass}>
        <label class={labelClass} for="sort">Sort by</label>
        <Select.Root
          type="single"
          value={widget.config.query.sort?.field ?? 'metric_value'}
          onValueChange={(value) => {
            widget.config.query.sort = {
              field: value as NonNullable<QueryWidgetDefinition['config']['query']['sort']>['field'],
              direction: widget.config.query.sort?.direction ?? 'desc',
            };
          }}
        >
          <Select.Trigger id="sort" class={controlClass}>
            {sortOptions.find((option) => option.value === (widget.config.query.sort?.field ?? 'metric_value'))?.label ?? 'Metric value'}
          </Select.Trigger>
          <Select.Content>
            {#each sortOptions as option}
              <Select.Item value={option.value}>{option.label}</Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      </div>

      <div class={fieldClass}>
        <label class={labelClass} for="sortDirection">Direction</label>
        <Select.Root
          type="single"
          value={widget.config.query.sort?.direction ?? 'desc'}
          onValueChange={(value) => {
            widget.config.query.sort = {
              field: widget.config.query.sort?.field ?? 'metric_value',
              direction: value as NonNullable<QueryWidgetDefinition['config']['query']['sort']>['direction'],
            };
          }}
        >
          <Select.Trigger id="sortDirection" class={controlClass}>
            {(widget.config.query.sort?.direction ?? 'desc') === 'asc' ? 'Ascending' : 'Descending'}
          </Select.Trigger>
          <Select.Content>
            <Select.Item value="desc">Descending</Select.Item>
            <Select.Item value="asc">Ascending</Select.Item>
          </Select.Content>
        </Select.Root>
      </div>
    </div>
  </section>

  <section class={sectionClass} aria-labelledby="widget-filters-title">
    <div class="flex items-center justify-between gap-3">
      <h3 id="widget-filters-title" class={sectionTitleClass}>Filters</h3>
      <Button
        variant="ghost"
        size="sm"
        onclick={addFilter}
        class="h-7 shrink-0 gap-1 rounded-md px-2 text-caption font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <Plus class="size-3" /> Add filter
      </Button>
    </div>

    {#if widgetFilters(widget).length > 0}
      <div class="space-y-3">
        {#each widgetFilters(widget) as filter, filterIndex}
          <div class="space-y-2">
            <div class="grid grid-cols-[minmax(0,1fr)_72px] gap-2">
              <Select.Root
                type="single"
                value={filter.column}
                onValueChange={(value) => updateFilterColumn(filter, value)}
              >
                <Select.Trigger class={`${controlClass} min-w-0`}>
                  {filterColumnOptionList.find((option) => option.value === filter.column)?.label ?? 'Span Name'}
                </Select.Trigger>
                <Select.Content>
                  {#each filterColumnOptionList as option}
                    <Select.Item value={option.value}>{option.label}</Select.Item>
                  {/each}
                </Select.Content>
              </Select.Root>

              <Select.Root type="single" bind:value={filter.operator}>
                <Select.Trigger class={operatorControlClass}>
                  {filterOperatorsForColumn(filter.column, widget.config.query.view).find((option) => option.value === filter.operator)?.label ?? '='}
                </Select.Trigger>
                <Select.Content>
                  {#each filterOperatorsForColumn(filter.column, widget.config.query.view) as option}
                    <Select.Item value={option.value} class="justify-center">{option.label}</Select.Item>
                  {/each}
                </Select.Content>
              </Select.Root>
            </div>

            <div class="flex items-center gap-2">
              {#if filterColumnValueType(filter.column, widget.config.query.view) === 'boolean'}
                <Select.Root
                  type="single"
                  value={filter.value === false ? 'false' : 'true'}
                  onValueChange={(value) => updateFilterValue(filter, value === 'true')}
                >
                  <Select.Trigger class={`${controlClass} flex-1`}>
                    {filter.value === false ? 'false' : 'true'}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="true">true</Select.Item>
                    <Select.Item value="false">false</Select.Item>
                  </Select.Content>
                </Select.Root>
              {:else}
                <Input
                  type={filterColumnValueType(filter.column, widget.config.query.view) === 'number' ? 'number' : 'text'}
                  value={String(filter.value ?? '')}
                  oninput={(event) => updateFilterValue(filter, (event.currentTarget as HTMLInputElement).value)}
                  placeholder="Value..."
                  class={`${inputClass} flex-1`}
                />
              {/if}
              <Button
                variant="ghost"
                size="icon"
                onclick={() => removeFilter(filterIndex)}
                class="size-8 shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                title="Remove filter"
                aria-label="Remove filter"
              >
                <Trash class="size-3.5" />
              </Button>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </section>
</div>
