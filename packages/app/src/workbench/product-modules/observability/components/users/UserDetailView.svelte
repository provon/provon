<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import type { UserSummary } from '$lib/api/observability-read-model';
  import { formatDate } from '$lib/utils/format';
  import { encodeCustomTimeRange } from '@provon/observability/time-range';

  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import UserRound from '@lucide/svelte/icons/user-round';
  import X from '@lucide/svelte/icons/x';

  import ConversationConsole from '../conversations/ConversationConsole.svelte';

  let {
    projectId,
    user,
    onClose = null,
    onBack = null,
    onOpenConversation = null,
  } = $props<{
    projectId: string;
    user: UserSummary;
    onClose?: (() => void) | null;
    onBack?: (() => void) | null;
    onOpenConversation?: ((conversationId: string) => void) | null;
  }>();

  const activityRange = $derived(encodeCustomTimeRange(user.firstSeen, user.lastSeen));
</script>

<div class="user-detail-root flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-card">
  <div class="flex h-11 shrink-0 items-center gap-2.5 border-b border-border px-3">
    {#if onBack}
      <Button
        variant="ghost"
        size="icon"
        class="size-7 shrink-0 text-muted-foreground hover:text-foreground"
        onclick={onBack}
        aria-label="Back"
        title="Back"
      >
        <ArrowLeft class="size-4" />
      </Button>
    {/if}
    <span
      class="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground"
    >
      <UserRound class="size-3.5" />
    </span>
    <h2 class="min-w-0 max-w-[min(22rem,40%)] shrink truncate text-subhead font-semibold text-foreground">
      {user.displayId}
    </h2>
    <span
      class="user-last-seen ml-auto inline-flex shrink-0 items-baseline gap-1 text-caption text-muted-foreground"
    >
      <span class="user-last-seen-label">Last seen</span>
      <span>{formatDate(user.lastSeen)}</span>
    </span>
    <div class="flex shrink-0 items-center gap-1">
      {#if onClose}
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

  <div class="relative flex min-h-0 flex-1 flex-col overflow-hidden">
    <ConversationConsole
      {projectId}
      source={{ kind: 'remote', scope: { kind: 'user', userId: user.id } }}
      dateRange={activityRange}
      tablePreferencesKey="observability.user-traces.v2"
      framed={false}
      {onOpenConversation}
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
