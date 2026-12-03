<script lang="ts">
  import { browser } from '$app/environment';
import { onDestroy } from 'svelte';
import { patchCurrentUrlSearchParams, setOrDeleteSearchParam } from '$lib/utils/url-query';
import {
    defaultTimeRange,
    normalizeTimeRangeValue,
  } from '@provon/observability/time-range';
import type { FacetState } from './types';
import type { FilterState } from '@provon/observability/list-filter';
import {
    decodeFacetState,
    decodeTypedFilterState,
    encodeFacetState,
    encodeTypedFilterState,
    pruneFacetState,
  } from './filter-model';

  let {
    entityLabel,
    query = $bindable(''),
    dateRange = $bindable(defaultTimeRange),
    facetState = $bindable({}),
    filterState = $bindable([]),
    defaultFacetState = {},
    enableDateRange = true,
    enableQuery = true,
    enableFilterState = false,
  }: {
    entityLabel: string;
    query?: string;
    dateRange?: string;
    facetState?: FacetState;
    filterState?: FilterState;
    defaultFacetState?: FacetState;
    enableDateRange?: boolean;
    enableQuery?: boolean;
    enableFilterState?: boolean;
  } = $props();

  const prefix = $derived(`dv:${entityLabel}`);
  const queryKey = $derived(`${prefix}:q`);
  const dateRangeKey = $derived(`${prefix}:range`);
  const filtersKey = $derived(`${prefix}:filters`);
  const typedFiltersKey = $derived(`${prefix}:typedFilters`);

  let initialized = false;
  let lastWrittenState = '';
  let writeTimeout: number | null = null;

  $effect(() => {
    if (!browser || initialized) return;

    const params = new URLSearchParams(window.location.search);
    if (enableQuery) query = params.get(queryKey) ?? query;
    if (enableDateRange) {
      dateRange = normalizeTimeRangeValue(
        params.get(dateRangeKey) ?? dateRange,
        defaultTimeRange,
      );
    }
    facetState = {
      ...defaultFacetState,
      ...decodeFacetState(params.get(filtersKey)),
    };
    if (enableFilterState) filterState = decodeTypedFilterState(params.get(typedFiltersKey));

    initialized = true;
  });

  $effect(() => {
    if (!browser || !initialized) return;

    const nextQuery = query.trim();
    const normalizedDateRange = enableDateRange
      ? normalizeTimeRangeValue(dateRange, defaultTimeRange)
      : '';
    if (enableDateRange && normalizedDateRange !== dateRange) dateRange = normalizedDateRange;
    const nextDateRange =
      enableDateRange && normalizedDateRange !== defaultTimeRange ? normalizedDateRange : '';
    const encodedFilters = encodeFacetState(removeDefaultFacetSelections(facetState, defaultFacetState));
    const encodedTypedFilters = enableFilterState ? encodeTypedFilterState(filterState) : '';
    const nextState = JSON.stringify({
      queryKey,
      query: enableQuery ? nextQuery : null,
      dateRangeKey,
      dateRange: nextDateRange,
      filtersKey,
      filters: encodedFilters,
      typedFiltersKey,
      typedFilters: encodedTypedFilters,
    });
    if (nextState === lastWrittenState) return;

    if (writeTimeout) window.clearTimeout(writeTimeout);
    writeTimeout = window.setTimeout(() => {
      patchCurrentUrlSearchParams((params) => {
        if (enableQuery) setOrDeleteSearchParam(params, queryKey, nextQuery);
        setOrDeleteSearchParam(params, dateRangeKey, nextDateRange);
        setOrDeleteSearchParam(params, filtersKey, encodedFilters);
        if (enableFilterState) setOrDeleteSearchParam(params, typedFiltersKey, encodedTypedFilters);
      });

      lastWrittenState = nextState;
      writeTimeout = null;
    }, 120);
  });

  onDestroy(() => {
    if (writeTimeout) window.clearTimeout(writeTimeout);
  });

  function removeDefaultFacetSelections(state: FacetState, defaults: FacetState): FacetState {
    const pruned = pruneFacetState(state);
    const next: FacetState = {};

    for (const [facetId, values] of Object.entries(pruned)) {
      const defaultValues = defaults[facetId] ?? [];
      const filteredValues = values.filter((value) => !defaultValues.includes(value));
      if (filteredValues.length > 0) next[facetId] = filteredValues;
    }

    return next;
  }
</script>
