<script lang="ts">
  import * as Accordion from "$lib/components/ui/accordion";
import * as Select from "$lib/components/ui/select";
import { Checkbox } from "$lib/components/ui/checkbox";
import { Button } from "$lib/components/ui/button";
import { Input } from "$lib/components/ui/input";
import { Badge } from "$lib/components/ui/badge";
import TimeRangeSelect from "$lib/components/ui/time-range-select/TimeRangeSelect.svelte";
import Lock from "@lucide/svelte/icons/lock";
import Plus from "@lucide/svelte/icons/plus";
import X from "@lucide/svelte/icons/x";
import ChevronDown from "@lucide/svelte/icons/chevron-down";
import type {
    FilterColumnDef,
    FilterColumnType,
    FilterCondition,
    FilterOperator,
    FilterState,
  } from "@provon/observability/list-filter";
import {
    defaultOperatorForType,
    emptyValueForType,
    operatorsForType,
  } from "@provon/observability/list-filter";
import type { ActiveFilterSummary, FacetState, FilterOption } from "./types";

  /**
   * Configuration-driven faceted filter sidebar. Consumers provide a list of
   * facet descriptors and a single `state` object keyed by facet id, instead
   * of binding a dedicated prop per facet.
   *
   * The sidebar is the single place where query conditions live: it owns the
   * active-condition chips, the reset affordance, the time range and every
   * facet. Callers must not mirror the same state in a second row on the page.
   */
  interface FacetDescriptor {
    id: string;
    title: string;
    options: FilterOption[];
    /**
     * When set, the facet is rendered read-only with a lock affordance and this
     * explanation. Used when a preset view already owns this dimension: the
     * view *is* a locked filter combination, so the lock is explained where
     * filters live rather than duplicated elsewhere in the page.
     */
    lockedReason?: string | null;
  }

  let {
    facets,
    state: selection = $bindable({}),
    onChange,
    hasActiveFilters,
    resetFilters,
    activeFilters = [],
    onRemoveFilter,
    filterColumns = [],
    filterState: typedFilters = $bindable([]),
    onFilterStateChange,
    dateRange = $bindable<string | undefined>(undefined),
    dateRangeTitle = 'Time range',
    emptyNote = null,
  }: {
    facets: FacetDescriptor[];
    state?: FacetState;
    onChange?: (state: FacetState) => void;
    hasActiveFilters: boolean;
    resetFilters: () => void;
    activeFilters?: ActiveFilterSummary[];
    onRemoveFilter?: (filter: ActiveFilterSummary) => void;
    filterColumns?: FilterColumnDef[];
    filterState?: FilterState;
    onFilterStateChange?: (state: FilterState) => void;
    /**
     * Time range as a wire-level value. A range is a filter field like any
     * other, so its control belongs here rather than in the page toolbar.
     * Leave undefined on views that have no time dimension.
     */
    dateRange?: string;
    dateRangeTitle?: string;
    /**
     * Contextual note pinned at the bottom of the rail, used in pre-data empty
     * states to explain when facet values will become available.
     */
    emptyNote?: string | null;
  } = $props();

  const hasDateRange = $derived(dateRange !== undefined);

  const selectedValueSets = $derived.by(() => {
    const sets = new Map<string, Set<string>>();
    for (const [facetId, values] of Object.entries(selection)) {
      sets.set(facetId, new Set(values));
    }
    return sets;
  });

  function toggleFacetValue(facetId: string, value: string): void {
    const current = selection[facetId] ?? [];
    const currentSet = selectedValueSets.get(facetId);
    const next = currentSet?.has(value)
      ? current.filter((v) => v !== value)
      : [...current, value];
    selection = { ...selection, [facetId]: next };
    onChange?.(selection);
  }

  function isChecked(facetId: string, value: string): boolean {
    return selectedValueSets.get(facetId)?.has(value) ?? false;
  }

  function selectedCount(facetId: string): number {
    return selection[facetId]?.length ?? 0;
  }

  const filterColumnById = $derived(new Map(filterColumns.map((column) => [column.id, column])));
  const hasAdvancedFilters = $derived(filterColumns.length > 0);

  function addCondition(): void {
    const column = filterColumns[0];
    if (!column) return;
    const next = [...typedFilters, createDefaultCondition(column)];
    typedFilters = next;
    advancedOpen = true;
    onFilterStateChange?.(next);
  }

  function updateCondition(index: number, condition: FilterCondition): void {
    const next = typedFilters.map((item, itemIndex) => itemIndex === index ? condition : item);
    typedFilters = next;
    onFilterStateChange?.(next);
  }

  function removeCondition(index: number): void {
    const next = typedFilters.filter((_, itemIndex) => itemIndex !== index);
    typedFilters = next;
    onFilterStateChange?.(next);
  }

  function setConditionColumn(index: number, columnId: string | undefined): void {
    const column = columnId ? filterColumnById.get(columnId) : null;
    if (!column) return;
    updateCondition(index, createDefaultCondition(column));
  }

  function setConditionOperator(index: number, rawOperator: string | undefined): void {
    const condition = typedFilters[index];
    if (!condition || !rawOperator) return;
    updateCondition(index, { ...condition, operator: rawOperator as FilterOperator } as FilterCondition);
  }

  function setConditionTextValue(index: number, value: string): void {
    const condition = typedFilters[index];
    if (!condition) return;
    if (condition.type === 'number') {
      updateCondition(index, { ...condition, value: Number(value) || 0 });
      return;
    }
    if (condition.type === 'datetime') {
      const timestamp = Date.parse(value);
      if (Number.isFinite(timestamp)) updateCondition(index, { ...condition, value: timestamp });
      return;
    }
    if (condition.type === 'string') {
      updateCondition(index, { ...condition, value });
    }
  }

  function setConditionOptionValue(index: number, value: string | undefined): void {
    const condition = typedFilters[index];
    if (!condition || !value) return;
    if (condition.type === 'stringOptions' || condition.type === 'arrayOptions') {
      updateCondition(index, { ...condition, value: [value] });
    }
  }

  function createDefaultCondition(column: FilterColumnDef): FilterCondition {
    const value = emptyValueForType(column.type);
    switch (column.type) {
      case 'datetime':
        return { type: 'datetime', column: column.id, operator: '>', value: Date.now() };
      case 'number':
        return { type: 'number', column: column.id, operator: '=', value: 0 };
      case 'string':
        return { type: 'string', column: column.id, operator: 'contains', value: '' };
      case 'stringOptions':
        return { type: 'stringOptions', column: column.id, operator: 'any of', value: [] };
      case 'arrayOptions':
        return { type: 'arrayOptions', column: column.id, operator: 'any of', value: [] };
      case 'null':
        return { type: 'null', column: column.id, operator: 'is null', value: null };
      default:
        return { type: column.type, column: column.id, operator: defaultOperatorForType(column.type), value } as FilterCondition;
    }
  }

  function optionValue(condition: FilterCondition): string {
    return Array.isArray(condition.value) ? (condition.value[0] ?? '') : '';
  }

  function conditionValue(condition: FilterCondition): string {
    if (condition.type === 'datetime') return localDatetimeValue(condition.value);
    if (condition.type === 'number') return String(condition.value);
    if (condition.type === 'string') return condition.value;
    return '';
  }

  function localDatetimeValue(value: number): string {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    const offsetMs = date.getTimezoneOffset() * 60_000;
    return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
  }

  function optionsForCondition(condition: FilterCondition): FilterOption[] {
    const facet = facets.find((candidate) => candidate.id === condition.column);
    return facet?.options ?? [];
  }

  function columnTypeLabel(type: FilterColumnType): string {
    if (type === 'stringOptions' || type === 'arrayOptions') return 'options';
    return type;
  }

  function visibleFacetOptions(facet: FacetDescriptor): FilterOption[] {
    const query = (facetSearch[facet.id] ?? '').trim().toLowerCase();
    if (!query) return facet.options.slice(0, 50);
    return facet.options
      .filter((option) => `${option.label} ${option.value}`.toLowerCase().includes(query))
      .slice(0, 50);
  }

  function updateFacetSearch(facetId: string, value: string): void {
    facetSearch = { ...facetSearch, [facetId]: value };
  }

  function selectOnlyFacetValue(facetId: string, value: string): void {
    selection = { ...selection, [facetId]: [value] };
    onChange?.(selection);
  }

  let expandedFacets = $state<string[]>([]);
  let facetSearch = $state<Record<string, string>>({});
  let advancedOpen = $state(false);
  let initialized = false;

  $effect(() => {
    if (typedFilters.length > 0) advancedOpen = true;
  });

  $effect(() => {
    if (!initialized) {
      expandedFacets = facets
        .filter((facet) => !facet.lockedReason && facet.options.length > 0)
        .map((facet) => facet.id);
      initialized = true;
    }
  });
</script>

<div data-faceted-filter-sidebar class="flex h-full w-full shrink-0 flex-col overflow-hidden border-r-0 bg-background text-foreground">
  <div class="sticky top-0 z-10 box-border flex h-9 shrink-0 items-center justify-between bg-background px-3">
    <h3 class="m-0 text-body font-medium text-foreground">Filters</h3>
    <Button
      variant="ghost"
      size="sm"
      class="h-8 rounded-md px-2 text-label text-muted-foreground hover:bg-sidebar-accent hover:text-foreground disabled:text-muted-foreground"
      disabled={!hasActiveFilters}
      onclick={resetFilters}
    >
      Clear all
    </Button>
  </div>

  {#if activeFilters.length > 0}
    <div class="flex flex-wrap gap-1.5 px-3 pb-2 pt-1">
      {#each activeFilters as filter (filter.id)}
        <button
          type="button"
          class="max-w-full rounded-md border border-border bg-muted px-2 py-1 text-left text-caption text-muted-foreground transition-colors hover:border-primary/30 hover:bg-primary/10 hover:text-primary"
          title={`Remove ${filter.label}: ${filter.value}`}
          onclick={() => onRemoveFilter?.(filter)}
        >
          <span class="font-medium">{filter.label}</span>
          <span class="mx-1 text-muted-foreground">=</span>
          <span>{filter.value}</span>
          <span class="ml-1 text-muted-foreground">x</span>
        </button>
      {/each}
    </div>
  {/if}

  {#if hasDateRange}
    <div class="px-3 pb-2">
      <div class="mb-1.5 text-caption font-medium text-muted-foreground">{dateRangeTitle}</div>
      <TimeRangeSelect bind:value={dateRange!} align="start" class="w-full justify-between" />
    </div>
  {/if}

  {#if hasAdvancedFilters}
    <div class="pb-1">
      <div class="flex h-9 items-center justify-between gap-2 px-3">
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-1.5 text-left text-caption font-medium text-muted-foreground hover:text-foreground"
          aria-expanded={advancedOpen}
          onclick={() => (advancedOpen = !advancedOpen)}
        >
          <ChevronDown class="size-3 shrink-0 transition-transform {advancedOpen ? '' : '-rotate-90'}" />
          <span class="truncate">Advanced conditions</span>
          {#if typedFilters.length > 0}
            <span class="rounded-md bg-primary/10 px-1.5 py-0.5 text-micro text-primary">{typedFilters.length}</span>
          {/if}
        </button>
        <Button
          variant="outline"
          size="sm"
          class="h-7 shrink-0 gap-1 rounded-md px-2 text-caption"
          onclick={addCondition}
        >
          <Plus class="size-3" />
          Add
        </Button>
      </div>

      {#if advancedOpen}
        <div class="flex flex-col gap-2 px-3 pb-2">
          {#each typedFilters as condition, index (`${condition.column}:${index}`)}
            {@const column = filterColumnById.get(condition.column)}
            <div class="rounded-lg border border-border bg-muted/20 p-2">
              <div class="mb-2 flex items-center justify-between gap-2">
                <Badge variant="secondary" class="rounded-md px-1.5 py-0 text-micro font-normal">
                  {columnTypeLabel(condition.type)}
                </Badge>
                <Button
                  variant="ghost"
                  size="icon"
                  class="h-6 w-6 rounded-md text-muted-foreground hover:text-foreground"
                  aria-label="Remove condition"
                  onclick={() => removeCondition(index)}
                >
                  <X class="size-3" />
                </Button>
              </div>

              <div class="flex flex-col gap-2">
                <Select.Root type="single" value={condition.column} onValueChange={(value) => setConditionColumn(index, value)}>
                  <Select.Trigger class="h-7 w-full rounded-md text-label shadow-none">
                    {column?.label ?? condition.column}
                  </Select.Trigger>
                  <Select.Content class="max-h-72 rounded-md border-border">
                    {#each filterColumns as candidate (candidate.id)}
                      <Select.Item value={candidate.id} class="text-label">
                        {candidate.label}
                      </Select.Item>
                    {/each}
                  </Select.Content>
                </Select.Root>

                <div class="grid grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] gap-2">
                  <Select.Root type="single" value={condition.operator} onValueChange={(value) => setConditionOperator(index, value)}>
                    <Select.Trigger class="h-7 rounded-md text-label shadow-none">
                      {condition.operator}
                    </Select.Trigger>
                    <Select.Content class="rounded-md border-border">
                      {#each operatorsForType(condition.type) as operator (operator)}
                        <Select.Item value={operator} class="text-label">{operator}</Select.Item>
                      {/each}
                    </Select.Content>
                  </Select.Root>

                  {#if condition.type === 'stringOptions' || condition.type === 'arrayOptions'}
                    <Select.Root type="single" value={optionValue(condition)} onValueChange={(value) => setConditionOptionValue(index, value)}>
                      <Select.Trigger class="h-7 rounded-md text-label shadow-none">
                        {optionValue(condition) || 'Select value'}
                      </Select.Trigger>
                      <Select.Content class="max-h-72 rounded-md border-border">
                        {#each optionsForCondition(condition) as option (option.value)}
                          <Select.Item value={option.value} class="text-label">
                            {option.label}
                          </Select.Item>
                        {/each}
                      </Select.Content>
                    </Select.Root>
                  {:else if condition.type === 'null'}
                    <div class="flex h-7 items-center rounded-md border border-border bg-muted px-2 text-label text-muted-foreground">No value</div>
                  {:else}
                    <Input
                      type={condition.type === 'number' ? 'number' : condition.type === 'datetime' ? 'datetime-local' : 'text'}
                      value={conditionValue(condition)}
                      class="h-7 text-label"
                      placeholder="Value"
                      oninput={(event) => setConditionTextValue(index, event.currentTarget.value)}
                    />
                  {/if}
                </div>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}

  <div class="min-h-0 flex-1 overflow-y-auto px-2">
    <Accordion.Root
      type="multiple"
      bind:value={expandedFacets}
      class="flex flex-col gap-0.5 rounded-none border-none py-1"
    >
      {#each facets as facet (facet.id)}
        {@const locked = Boolean(facet.lockedReason)}
        <Accordion.Item
          value={facet.id}
          disabled={locked || facet.options.length === 0}
          class="rounded-md px-1.5 transition-colors {locked
            ? ''
            : 'hover:bg-sidebar-accent/40'} {!locked && facet.options.length === 0 ? 'opacity-45 grayscale' : ''}"
        >
          {#if locked}
            <!--
              A preset view owns this dimension, so the facet is read-only: the
              view *is* this filter. Explaining it here keeps the lock where
              filters live instead of mirroring view state elsewhere on the page.
            -->
            <div class="py-1.5">
              <div class="flex w-full items-center justify-between gap-2 text-caption font-medium leading-none text-muted-foreground">
                <span>{facet.title}</span>
                <Lock class="size-3 shrink-0" aria-hidden="true" />
              </div>
              <p class="m-0 mt-2 mb-1 rounded-md bg-primary/5 px-2 py-1.5 text-micro leading-snug text-muted-foreground">
                {facet.lockedReason}
              </p>
            </div>
          {:else}
            <Accordion.Trigger class="py-1.5 text-caption font-medium leading-none text-muted-foreground hover:text-foreground hover:no-underline aria-expanded:text-foreground">
              <span class="flex w-full items-center justify-between gap-2">
                <span>{facet.title}</span>
                {#if selectedCount(facet.id) > 0}
                  <span class="rounded-md bg-primary/10 px-1.5 py-0.5 text-micro text-primary">{selectedCount(facet.id)}</span>
                {/if}
              </span>
            </Accordion.Trigger>
            <Accordion.Content class="flex flex-col gap-2 pb-3">
            {#if facet.options.length > 6}
              <Input
                value={facetSearch[facet.id] ?? ''}
                class="h-7 text-label"
                placeholder={`Search ${facet.title.toLowerCase()}...`}
                oninput={(event) => updateFacetSearch(facet.id, event.currentTarget.value)}
              />
            {/if}
            {#each visibleFacetOptions(facet) as option (option.value)}
              {@const optionDisabled = Boolean(option.disabled)}
              <label
                class="group flex items-center gap-2 text-label {optionDisabled
                  ? 'cursor-not-allowed opacity-45'
                  : 'cursor-pointer text-muted-foreground transition-colors hover:text-foreground'}"
                aria-disabled={optionDisabled || undefined}
              >
                <Checkbox
                  class="border-border bg-background data-checked:border-primary data-checked:bg-primary"
                  checked={isChecked(facet.id, option.value)}
                  disabled={optionDisabled}
                  onCheckedChange={() => toggleFacetValue(facet.id, option.value)}
                />
                <span class="flex-1 overflow-hidden text-ellipsis whitespace-nowrap {optionDisabled
                  ? ''
                  : 'group-hover:text-foreground'}">{option.label}</span>
                <span class="shrink-0 text-micro tabular-nums text-muted-foreground">
                  {option.count >= 1000 ? (option.count / 1000).toFixed(1) + 'K' : option.count}
                </span>
                {#if !optionDisabled}
                  <button
                    type="button"
                    class="hidden rounded px-1 py-0.5 text-micro text-primary hover:bg-primary/10 group-hover:inline-flex"
                    onclick={(event) => {
                      event.preventDefault();
                      selectOnlyFacetValue(facet.id, option.value);
                    }}
                  >
                    Only
                  </button>
                {/if}
              </label>
            {/each}
            {#if visibleFacetOptions(facet).length === 0}
              <div class="px-2 py-2 text-caption text-muted-foreground">No values match this search.</div>
            {/if}
            </Accordion.Content>
          {/if}
        </Accordion.Item>
      {/each}
    </Accordion.Root>
  </div>

  {#if emptyNote}
    <div class="shrink-0 px-3 pb-2 pt-1 text-micro leading-snug text-muted-foreground">
      {emptyNote}
    </div>
  {/if}
</div>

<style>
  :global([data-faceted-filter-sidebar] [data-slot='accordion-content']) {
    animation: none;
  }
</style>
