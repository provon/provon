<script lang="ts">
  import { page } from '$app/state';
import { onDestroy } from 'svelte';
import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
import UserDetailView from '../../../../../components/users/UserDetailView.svelte';
import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
import type { UserDetailData } from '$lib/observability/user-detail';

  let { data } = $props();
  const observabilityHref = $derived(workspaceProjectRoutes.traces(data.projectSlug));
  const userId = $derived(data.userId);
  const user: UserDetailData['user'] = $derived(data.user);
  const error = $derived(user ? null : `user "${userId}" not found in current user summaries`);

  $effect(() => {
    setPageBreadcrumb({
      label: userId,
      pathname: page.url.pathname,
    });
  });

  onDestroy(() => {
    setPageBreadcrumb(null);
  });
</script>

<div class="h-full overflow-hidden bg-background">
  {#if error}
    <EmptyState
      variant="error"
      title="User is unavailable"
      description={error}
      linkHref={observabilityHref}
      linkText="Return to trace evidence"
    />
  {:else if user}
    <UserDetailView projectId={data.projectId} {user} presentation="page" />
  {/if}
</div>
