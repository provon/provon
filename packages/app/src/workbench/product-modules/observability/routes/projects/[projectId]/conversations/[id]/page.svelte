<script lang="ts">
  import { page } from '$app/state';
  import { onDestroy } from 'svelte';
  import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';

  let { data } = $props();
  const tracesHref = $derived(workspaceProjectRoutes.traces(data.projectSlug));
  const conversationId = $derived(data.conversationId);

  const breadcrumbLabel = $derived(conversationId);

  $effect(() => {
    setPageBreadcrumb({
      label: breadcrumbLabel,
      pathname: page.url.pathname,
    });
  });

  onDestroy(() => {
    setPageBreadcrumb(null);
  });
</script>

<EmptyState
  variant="error"
  title="Conversation unavailable"
  description="This conversation has no stored traces"
  linkHref={tracesHref}
  linkText="Return to Traces"
/>
