<script lang="ts">
  import { goto } from '$app/navigation';
  import { untrack } from 'svelte';
  import { toast } from 'svelte-sonner';
  import type { SearchWidgetDefinition, SearchWidgetMode } from '@provon/observability/dashboards/definition';
  import SearchInput from '$lib/components/ui/search-input/SearchInput.svelte';
  import SearchModeSelector from '$lib/components/ui/search-mode-selector/SearchModeSelector.svelte';
  import { projectSearchOptions, resolveProjectSearchHref } from '../../../observability/client/project-search-navigation';

  let { widget, projectSlug } = $props<{ widget: SearchWidgetDefinition; projectSlug: string }>();
  let query = $state('');
  let searchMode = $state<SearchWidgetMode>(untrack(() => widget.config.defaultMode));
  let navigating = $state(false);
  let seedKey = '';
  $effect(() => {
    const nextKey = `${projectSlug}:${widget.id}:${widget.config.defaultMode}`;
    if (nextKey !== seedKey) {
      seedKey = nextKey;
      searchMode = widget.config.defaultMode;
      query = '';
    }
  });
  const primaryOption = projectSearchOptions[0]!;
  const activeOption = $derived(projectSearchOptions.find((option) => option.value === searchMode) ?? primaryOption);

  async function submitSearch(): Promise<void> {
    if (navigating) return;
    const href = resolveProjectSearchHref(projectSlug, searchMode, query);
    if (!href) return;
    navigating = true;
    try {
      await goto(href);
    } catch {
      toast.error('Could not open search. Try again.');
    } finally {
      navigating = false;
    }
  }
</script>

<div class="flex min-h-0 w-full flex-1 items-center">
  <form role="search" aria-label={widget.title} autocomplete="off" class="w-full min-w-0" onsubmit={(event) => { event.preventDefault(); void submitSearch(); }}>
    <SearchInput bind:value={query} size="md" loading={navigating} disabled={navigating} placeholder={activeOption.placeholder} containerClass="h-11 min-w-0 rounded-lg" inputClass="text-body" iconClass="left-3.5">
      {#snippet trailing()}
        <SearchModeSelector bind:value={searchMode} ariaLabel="Search scope" metadataOption={primaryOption} fullTextOptions={projectSearchOptions.slice(1)} />
      {/snippet}
    </SearchInput>
  </form>
</div>
