<script lang="ts">
  import ResizableDetailDrawer from '$lib/components/shell/ResizableDetailDrawer.svelte';
  import DetailSkeleton from '$lib/components/shell/DetailSkeleton.svelte';
  import type { UserSummary } from '$lib/api/observability-read-model';
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import { apiClient } from '$lib/api/browser-client';
  import { loadUserDetail } from '$lib/observability/user-detail';
  import UserDetailView from './UserDetailView.svelte';

  let {
    projectId,
    user: initialUser = null,
    userId = null,
    onClose,
  } = $props<{
    projectId: string;
    user?: UserSummary | null;
    userId?: string | null;
    onClose: () => void;
  }>();

  let user = $state<UserSummary | null>(null);
  let loading = $state(false);
  let error = $state<string | null>(null);

  $effect(() => {
    if (initialUser) {
      user = initialUser;
      loading = false;
      error = null;
      return;
    }
    if (!userId) {
      user = null;
      loading = false;
      error = null;
      return;
    }

    loading = true;
    error = null;
    void loadUserDetail(apiClient.withProject(projectId), userId)
      .then((data) => {
        user = data.user;
        if (!user) {
          error = `User "${userId}" not found in current project observations.`;
        }
      })
      .catch((err: unknown) => {
        error = err instanceof Error ? err.message : 'Failed to load user details.';
      })
      .finally(() => {
        loading = false;
      });
  });
</script>

<ResizableDetailDrawer
  {onClose}
  hideCloseButton
  initialFocus="content"
  resizeHandleLabel="Resize user detail drawer"
>
  {#if loading}
    <DetailSkeleton />
  {:else if error}
    <div class="flex h-full flex-col bg-card p-6">
      <EmptyState
        variant="error"
        title="User details are unavailable"
        description={error}
      />
    </div>
  {:else if user}
    <UserDetailView {projectId} {user} presentation="drawer" {onClose} />
  {/if}
</ResizableDetailDrawer>
