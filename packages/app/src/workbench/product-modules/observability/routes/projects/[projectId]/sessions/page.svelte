<script lang="ts">
  import SessionsPage from '../../../../components/conversations/SessionsPage.svelte';

  import type { Snapshot } from '@sveltejs/kit';
  let { data } = $props();
  let sessionsPage = $state<SessionsPage | null>(null);
  export const snapshot: Snapshot = {
    capture: () => sessionsPage?.capture() ?? null,
    restore: (state) => { if (state) void sessionsPage?.restore(state); },
  };
</script>

<svelte:head>
  <title>Sessions · Provon</title>
</svelte:head>

<SessionsPage
  bind:this={sessionsPage}
  projectId={data.projectId}
  queriesEnabled={data.project.activatedAt !== null}
  initialQuery={data.initialQuery}
  initialSearchMode={data.initialSearchMode}
  initialDateRange={data.initialDateRange}
  initialFacetState={data.initialFacetState}
  initialFilterState={data.initialFilterState}
  initialConversationSummaries={data.initialConversationSummaries}
  initialConversationPagination={data.initialConversationPagination}
  initialConversationError={data.initialConversationError}
  initialTraceStats={data.initialTraceStats}
  initialTraceStatsError={data.initialTraceStatsError}
  initialIssue={data.initialIssue}
/>
