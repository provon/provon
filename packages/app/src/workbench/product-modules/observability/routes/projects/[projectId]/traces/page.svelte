<script lang="ts">
  import TracesPage from '../../../../components/traces/TracesPage.svelte';

  import type { Snapshot } from '@sveltejs/kit';
  let { data } = $props();
  let tracesPage = $state<TracesPage | null>(null);
  export const snapshot: Snapshot = {
    capture: () => tracesPage?.capture() ?? null,
    restore: (state) => { if (state) void tracesPage?.restore(state); },
  };
</script>

<svelte:head>
  <title>Traces · Provon</title>
</svelte:head>

<TracesPage
  bind:this={tracesPage}
  projectId={data.projectId}
  queriesEnabled={data.project.activatedAt !== null}
  initialQuery={data.initialQuery}
  initialSearchMode={data.initialSearchMode}
  initialDateRange={data.initialDateRange}
  initialFacetState={data.initialFacetState}
  initialFilterState={data.initialFilterState}
  initialTraceSummaries={data.initialTraceSummaries}
  initialTracePagination={data.initialTracePagination}
  initialTraceError={data.initialTraceError}
  initialTraceStats={data.initialTraceStats}
  initialTraceStatsError={data.initialTraceStatsError}
  initialIssue={data.initialIssue}
/>
