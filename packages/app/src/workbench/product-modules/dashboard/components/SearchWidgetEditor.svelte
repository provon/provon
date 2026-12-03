<script lang="ts">
  import type { SearchWidgetDefinition } from '@provon/observability/dashboards/definition';
  import {
    dashboardWidgetColumnSpans,
    dashboardWidgetRowSpans,
  } from '@provon/observability/dashboards/layout';
  import {
    formatDashboardWidgetColumnSpan,
    formatDashboardWidgetRowSpan,
  } from './dashboard-layout';
  import { Input } from '$lib/components/ui/input';
  import * as Select from '$lib/components/ui/select';
  import {
    INSPECTOR_CONTROL_CLASS,
    INSPECTOR_FIELD_CLASS,
    INSPECTOR_INPUT_CLASS,
    INSPECTOR_LABEL_CLASS,
  } from '$lib/components/ui/inspector-tokens';
  import { projectSearchOptions } from '../../observability/client/project-search-navigation';

  let { widget = $bindable() } = $props<{ widget: SearchWidgetDefinition }>();

  const fieldClass = INSPECTOR_FIELD_CLASS;
  const labelClass = INSPECTOR_LABEL_CLASS;
  const controlClass = INSPECTOR_CONTROL_CLASS;
  const inputClass = INSPECTOR_INPUT_CLASS;
</script>

<div class="space-y-4">
  <div class={fieldClass}>
    <label for="search-widget-title" class={labelClass}>Title</label>
    <Input id="search-widget-title" bind:value={widget.title} class={inputClass} />
  </div>

  <div class={fieldClass}>
    <label for="search-widget-mode" class={labelClass}>Default search mode</label>
    <Select.Root type="single" bind:value={widget.config.defaultMode}>
      <Select.Trigger id="search-widget-mode" class={controlClass}>
        {projectSearchOptions.find((option) => option.value === widget.config.defaultMode)?.label}
      </Select.Trigger>
      <Select.Content>
        {#each projectSearchOptions as option}
          <Select.Item value={option.value}>{option.menuLabel}</Select.Item>
        {/each}
      </Select.Content>
    </Select.Root>
  </div>

  <div class="grid grid-cols-2 gap-2">
    <div class={fieldClass}>
      <label for="search-widget-width" class={labelClass}>Width</label>
      <Select.Root
        type="single"
        value={String(widget.layout.columnSpan)}
        onValueChange={(value) => {
          widget.layout.columnSpan = Number(value) as SearchWidgetDefinition['layout']['columnSpan'];
        }}
      >
        <Select.Trigger id="search-widget-width" class={controlClass}>
          {formatDashboardWidgetColumnSpan(widget.layout.columnSpan)}
        </Select.Trigger>
        <Select.Content>
          {#each dashboardWidgetColumnSpans as width}
            <Select.Item value={String(width)}>{formatDashboardWidgetColumnSpan(width)}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>

    <div class={fieldClass}>
      <label for="search-widget-height" class={labelClass}>Height</label>
      <Select.Root
        type="single"
        value={String(widget.layout.rowSpan)}
        onValueChange={(value) => {
          widget.layout.rowSpan = Number(value) as SearchWidgetDefinition['layout']['rowSpan'];
        }}
      >
        <Select.Trigger id="search-widget-height" class={controlClass}>
          {formatDashboardWidgetRowSpan(widget.layout.rowSpan)}
        </Select.Trigger>
        <Select.Content>
          {#each dashboardWidgetRowSpans as height}
            <Select.Item value={String(height)}>{formatDashboardWidgetRowSpan(height)}</Select.Item>
          {/each}
        </Select.Content>
      </Select.Root>
    </div>
  </div>

  <p class="text-caption leading-relaxed text-muted-foreground">
    Search terms are not saved with the dashboard.
  </p>
</div>
