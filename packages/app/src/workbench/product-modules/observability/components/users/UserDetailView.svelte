<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import type { UserSummary } from '$lib/api/observability-read-model';
  import { formatDate } from '$lib/utils/format';
  import { activeProject } from '$lib/workspace/state';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { encodeCustomTimeRange } from '@provon/observability/time-range';

  import UserRound from '@lucide/svelte/icons/user-round';
  import Maximize2 from '@lucide/svelte/icons/maximize-2';
  import X from '@lucide/svelte/icons/x';

  import ConversationConsole from '../conversations/ConversationConsole.svelte';

  let {
    projectId,
    user,
    presentation,
    onClose = null,
  } = $props<{
    projectId: string;
    user: UserSummary;
    presentation: 'page' | 'drawer';
    onClose?: (() => void) | null;
  }>();

  const activityRange = $derived(encodeCustomTimeRange(user.firstSeen, user.lastSeen));
  const userHref = $derived(
    $activeProject ? workspaceProjectRoutes.users($activeProject.slug, user.id) : null,
  );
</script>

<div
  class="user-detail-root flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-card {presentation ===
  'page'
    ? 'rounded-md border border-border'
    : ''}"
>
  <div class="flex h-11 shrink-0 items-center gap-2.5 border-b border-border px-3">
    <span
      class="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground"
    >
      <UserRound class="size-3.5" />
    </span>
    <svelte:element
      this={presentation === 'page' ? 'h1' : 'h2'}
      class="min-w-0 max-w-[min(22rem,40%)] shrink truncate text-subhead font-semibold text-foreground"
    >
      {user.displayId}
    </svelte:element>
    <span
      class="user-last-seen ml-auto inline-flex shrink-0 items-baseline gap-1 text-caption text-muted-foreground"
    >
      <span class="user-last-seen-label">Last seen</span>
      <span>{formatDate(user.lastSeen)}</span>
    </span>
    <div class="flex shrink-0 items-center gap-1">
      {#if presentation === 'drawer' && userHref}
        <Button
          variant="ghost"
          size="icon"
          class="size-7"
          href={userHref}
          aria-label="Open user page"
          title="Open user page"
        >
          <Maximize2 class="size-3.5" />
        </Button>
      {/if}
      {#if presentation === 'drawer' && onClose}
        <span class="mx-1 h-4 w-px bg-border" aria-hidden="true"></span>
        <Button
          variant="ghost"
          size="icon"
          class="size-7"
          onclick={onClose}
          aria-label="Close user detail"
          title="Close"
        >
          <X class="size-4" />
        </Button>
      {/if}
    </div>
  </div>

  <div class="relative min-h-0 flex-1 overflow-hidden">
    <ConversationConsole
      {projectId}
      source={{ kind: 'remote', scope: { kind: 'user', userId: user.id } }}
      dateRange={activityRange}
      tablePreferencesKey="observability.user-sessions.v2"
      framed={false}
    />
  </div>
</div>

<style>
  .user-detail-root {
    container: user-detail / inline-size;
  }

  @container user-detail (max-width: 48rem) {
    .user-last-seen-label {
      display: none;
    }
  }

  @container user-detail (max-width: 36rem) {
    .user-last-seen {
      display: none;
    }
  }
</style>
