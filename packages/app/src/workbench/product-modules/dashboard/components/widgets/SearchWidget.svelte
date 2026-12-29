<script lang="ts">
  import { untrack } from 'svelte';
  import type { SearchWidgetDefinition, SearchWidgetMode } from '@provon/observability/dashboards/definition';
  import SearchInput from '$lib/components/ui/search-input/SearchInput.svelte';
  import SearchModeSelector from '$lib/components/ui/search-mode-selector/SearchModeSelector.svelte';
  import { openTraceExplorerList } from '$lib/observability/trace-explorer.svelte';
  import {
    projectSearchOptions,
    resolveProjectSearchFilters,
  } from '../../../observability/client/project-search-navigation';

  let {
    projectId,
    widget,
  }: { projectId: string; widget: SearchWidgetDefinition } = $props();
  let query = $state('');
  let searchMode = $state<SearchWidgetMode>(untrack(() => widget.config.defaultMode));
  let seedKey = '';
  $effect(() => {
    const nextKey = `${projectId}:${widget.id}:${widget.config.defaultMode}`;
    if (nextKey !== seedKey) {
      seedKey = nextKey;
      searchMode = widget.config.defaultMode;
      query = '';
    }
  });
  const primaryOption = projectSearchOptions[0]!;
  const activeOption = $derived(projectSearchOptions.find((option) => option.value === searchMode) ?? primaryOption);

  function submitSearch(): void {
    const filters = resolveProjectSearchFilters(searchMode, query);
    if (!filters) return;
    openTraceExplorerList(projectId, filters);
  }
</script>

<div class="flex min-h-0 w-full flex-1 items-center">
  <form role="search" aria-label={widget.title} autocomplete="off" class="w-full min-w-0" onsubmit={(event) => { event.preventDefault(); submitSearch(); }}>
    <SearchInput bind:value={query} size="md" placeholder={activeOption.placeholder} containerClass="h-11 min-w-0 rounded-lg" inputClass="text-body" iconClass="left-3.5">
      {#snippet trailing()}
        <SearchModeSelector bind:value={searchMode} ariaLabel="Search scope" metadataOption={primaryOption} fullTextOptions={projectSearchOptions.slice(1)} />
      {/snippet}
    </SearchInput>
  </form>
</div>
