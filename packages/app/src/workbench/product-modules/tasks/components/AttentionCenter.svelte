<script lang="ts">
  import { goto } from '$app/navigation';
  import { toast } from 'svelte-sonner';
  import Bell from '@lucide/svelte/icons/bell';
  import Settings from '@lucide/svelte/icons/settings';
  import { apiClient } from '$lib/api/browser-client';
  import {
    getAttentionNotificationPreferences,
    listTaskAttention,
  } from '$lib/api/tasks';
  import { Button } from '$lib/components/ui/button';
  import * as Popover from '$lib/components/ui/popover';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { openSettings } from '../../settings/settings-url';
  import { projectSettingsHref } from '../../settings/settings-route';
  import type {
    TaskAttentionKind,
    TaskAttentionNotice,
  } from '@provon/tasks/task-attention';
  import type { AttentionNotificationPreferences } from '@provon/tasks/attention-notifications';

  let {
    projectId,
    projectSlug,
    userId,
  }: {
    projectId: string;
    projectSlug: string;
    userId: string;
  } = $props();

  const intervalMs = 15_000;
  const noticeMaxAgeMs = 24 * 60 * 60 * 1000;

  let items = $state<TaskAttentionNotice[]>([]);
  let open = $state(false);
  let failed = $state(false);

  function notificationTitle(kind: TaskAttentionKind): string {
    switch (kind) {
      case 'answer':
        return 'A task needs your answer';
      case 'unblock':
        return 'A task needs access to continue';
      case 'reconnect':
        return 'A task needs you to reconnect';
      case 'decide':
        return 'A task stopped and needs your decision';
      case 'review':
        return 'A task is ready for review';
    }
  }

  function taskHref(taskId: string): string {
    return workspaceProjectRoutes.task(projectSlug, taskId);
  }

  function showNotice(
    fresh: TaskAttentionNotice[],
    slug: string,
    preferences: AttentionNotificationPreferences,
  ): void {
    const first = fresh[0]!;
    const single = fresh.length === 1;
    const href = workspaceProjectRoutes.task(slug, first.taskId);
    const headline = single
      ? notificationTitle(first.attention.kind)
      : `${fresh.length} tasks need your attention`;

    if (preferences.system && (document.hidden || !document.hasFocus())) {
      try {
        // Keep task contents off the OS lock screen.
        const alert = new Notification('Provon: a task needs you', {
          body: single
            ? 'Open Provon to see what happened and what to do next.'
            : `${fresh.length} tasks need attention. Open Provon to see what to do next.`,
          tag: `provon-attention-${first.attention.id}`,
        });
        alert.onclick = () => {
          alert.close();
          window.focus();
          void goto(href);
        };
        return;
      } catch {
        // Fall back to the Workbench when system delivery is unavailable.
      }
    }
    if (single && window.location.pathname === href && document.hasFocus()) return;
    toast(headline, {
      description: single ? first.taskTitle : 'Open Provon to see what needs you.',
      action: { label: single ? 'Open task' : 'Open first task', onClick: () => void goto(href) },
      duration: 12_000,
    });
  }

  $effect(() => {
    const project = projectId;
    const slug = projectSlug;
    const user = userId;
    const client = apiClient.withProject(project);
    const seenKey = `provon:seen-attention:${project}:${user}`;
    const seen = new Set<string>();
    let stopped = false;
    let inflight = false;

    async function refresh(): Promise<void> {
      if (stopped || inflight) return;
      inflight = true;
      try {
        const [result, preferenceResult] = await Promise.all([
          listTaskAttention(client),
          getAttentionNotificationPreferences(client),
        ]);
        if (stopped) return;
        items = result.items;
        failed = false;
        try {
          const stored: unknown = JSON.parse(localStorage.getItem(seenKey) ?? '[]');
          if (Array.isArray(stored)) for (const id of stored) if (typeof id === 'string') seen.add(id);
        } catch {
          // The current tab can still deduplicate when storage is unavailable.
        }
        const cutoff = Date.now() - noticeMaxAgeMs;
        const preferences = preferenceResult.preferences;
        const fresh = result.items.filter(
          ({ attention }) =>
            attention.since >= cutoff &&
            !seen.has(attention.id) &&
            preferences.kinds[attention.kind] !== false,
        );
        if (!fresh.length) return;
        for (const { attention } of fresh) seen.add(attention.id);
        try {
          localStorage.setItem(seenKey, JSON.stringify([...seen].slice(-400)));
        } catch {
          // Alert even if the browser cannot persist the seen set.
        }
        showNotice(fresh, slug, preferences);
      } catch {
        if (!stopped) failed = true;
      } finally {
        inflight = false;
      }
    }

    void refresh();
    const timer = setInterval(() => void refresh(), intervalMs);
    const refreshOnFocus = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener('visibilitychange', refreshOnFocus);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshOnFocus);
    };
  });
</script>

<Popover.Root bind:open>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="ghost"
        size="icon-sm"
        class="relative size-8 shrink-0 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
        aria-label={items.length > 0 ? `Needs you, ${items.length}` : 'Needs you'}
        title="Needs you"
      >
        <Bell class="size-4" />
        {#if items.length > 0}
          <span class="absolute -end-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-micro font-semibold leading-none text-destructive-foreground ring-2 ring-sidebar">
            {items.length}
          </span>
        {/if}
      </Button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content
    align="start"
    side="top"
    sideOffset={8}
    collisionPadding={8}
    class="z-(--z-shell-overlay) w-80 rounded-md border-border bg-popover p-2 shadow-lg"
  >
    <div class="flex items-center justify-between gap-2 px-2 py-1.5">
      <h2 class="m-0 text-label font-semibold text-foreground">Needs you</h2>
      <span class="text-caption text-muted-foreground">
        {items.length} {items.length === 1 ? 'task' : 'tasks'}
      </span>
    </div>
    {#if failed}
      <p class="m-0 px-2 py-3 text-caption text-destructive-muted-foreground">
        Could not load tasks that need you.
      </p>
    {:else if items.length === 0}
      <p class="m-0 px-2 py-4 text-label text-muted-foreground">Nothing needs you right now.</p>
    {:else}
      <ul class="m-0 flex max-h-80 list-none flex-col gap-0.5 overflow-y-auto p-0">
        {#each items as item (item.attention.id)}
          <li>
            <a
              href={taskHref(item.taskId)}
              onclick={() => (open = false)}
              class="flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-2 no-underline transition-colors hover:bg-foreground/5"
            >
              <span class="truncate text-label font-medium text-foreground">{item.taskTitle}</span>
              <span class="truncate text-caption text-muted-foreground">{item.attention.headline}</span>
            </a>
          </li>
        {/each}
      </ul>
    {/if}
    <div class="mt-1 border-t border-border-subtle px-1 pt-1.5">
      <button
        type="button"
        class="flex h-8 w-full items-center gap-2 rounded-md px-2 text-label text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
        onclick={() => {
          open = false;
          openSettings(projectSettingsHref(projectSlug, 'notifications'));
        }}
      >
        <Settings class="size-3.5" />
        Notification settings
      </button>
    </div>
  </Popover.Content>
</Popover.Root>
