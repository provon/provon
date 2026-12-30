<script lang="ts">
  import { untrack, type Component } from 'svelte';
  import { goto } from '$app/navigation';
  import { toast } from 'svelte-sonner';
  import Archive from '@lucide/svelte/icons/archive';
  import ArchiveRestore from '@lucide/svelte/icons/archive-restore';
  import AtSign from '@lucide/svelte/icons/at-sign';
  import Bell from '@lucide/svelte/icons/bell';
  import Check from '@lucide/svelte/icons/check';
  import CheckCheck from '@lucide/svelte/icons/check-check';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import CircleHelp from '@lucide/svelte/icons/circle-help';
  import Clock from '@lucide/svelte/icons/clock';
  import CornerUpLeft from '@lucide/svelte/icons/corner-up-left';
  import Eye from '@lucide/svelte/icons/eye';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import Mail from '@lucide/svelte/icons/mail';
  import MessageSquare from '@lucide/svelte/icons/message-square';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import Settings from '@lucide/svelte/icons/settings';
  import WifiOff from '@lucide/svelte/icons/wifi-off';
  import { apiClient } from '$lib/api/browser-client';
  import {
    getInboxNotificationPreferences,
    listInbox,
    setInboxItemArchived,
    setInboxItemRead,
    setInboxItemsArchived,
    setInboxItemsRead,
    snoozeInboxItem,
  } from '$lib/api/inbox';
  import { Button } from '$lib/components/ui/button';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import * as Popover from '$lib/components/ui/popover';
  import { Skeleton } from '$lib/components/ui/skeleton';
  import { cn } from '$lib/utils';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { openSettings } from '../../settings/settings-url';
  import { projectSettingsHref } from '../../settings/settings-route';
  import { formatTaskListAge, formatTaskListTime } from '../../tasks/components/task-view';
  import type { InboxCounts, InboxEntry, InboxItemKind, InboxView } from '@provon/inbox/inbox';
  import type { InboxNotificationPreferences } from '@provon/inbox/inbox-notifications';
  import {
    INBOX_KIND_META,
    formatInboxBadgeCount,
    formatSnoozeReturnLabel,
    freshInboxEntries,
    inboxEntryGuidancePreview,
    inboxEntryKey,
    inboxNotificationTitle,
    inboxSnoozePresets,
    orderInboxEntries,
    type InboxSnoozePreset,
  } from './inbox-menu-view';

  let {
    projectId,
    projectSlug,
    userId,
  }: {
    projectId: string;
    projectSlug: string;
    userId: string;
  } = $props();

  type KindIcon = Component<{ class?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;

  const KIND_ICONS: Record<InboxItemKind, KindIcon> = {
    answer: CircleHelp,
    unblock: KeyRound,
    reconnect: WifiOff,
    decide: CircleAlert,
    review: Eye,
    mention: AtSign,
    reply: CornerUpLeft,
    comment: MessageSquare,
  };

  const intervalMs = 15_000;
  const noticeMaxAgeMs = 24 * 60 * 60 * 1000;

  const tabs: readonly { view: InboxView; label: string }[] = [
    { view: 'inbox', label: 'Inbox' },
    { view: 'snoozed', label: 'Snoozed' },
    { view: 'archived', label: 'Archived' },
  ];

  let view = $state<InboxView>('inbox');
  let itemsByView = $state<Record<InboxView, InboxEntry[]>>({
    inbox: [],
    snoozed: [],
    archived: [],
  });
  let counts = $state<InboxCounts>({ inbox: 0, unread: 0, snoozed: 0, archived: 0 });
  let loadedViews = $state<Record<InboxView, boolean>>({
    inbox: false,
    snoozed: false,
    archived: false,
  });
  let open = $state(false);
  let failed = $state(false);
  let nowMs = $state(Date.now());
  let activeKey = $state<string | null>(null);
  let openSnoozeKey = $state<string | null>(null);
  let snoozePresets = $state<InboxSnoozePreset[]>([]);
  let bulkBusy = $state(false);
  let pendingMutations = 0;
  let lastProjectKey = '';

  const visibleItems = $derived(orderInboxEntries(itemsByView[view], view));
  const unreadCount = $derived(
    loadedViews.inbox ? itemsByView.inbox.filter((entry) => !entry.read).length : counts.unread,
  );
  const readCount = $derived(
    loadedViews.inbox ? itemsByView.inbox.filter((entry) => entry.read).length : 0,
  );
  const badgeText = $derived(formatInboxBadgeCount(unreadCount));
  const isInitialLoading = $derived(!loadedViews[view] && !failed);

  function taskHref(taskId: string): string {
    return workspaceProjectRoutes.task(projectSlug, taskId);
  }

  function tabCount(target: InboxView): number {
    return target === 'inbox' && loadedViews.inbox ? itemsByView.inbox.length : counts[target];
  }

  function truncateTitle(title: string, limit = 44): string {
    return title.length > limit ? `${title.slice(0, limit - 1)}…` : title;
  }

  function showNotice(
    fresh: InboxEntry[],
    slug: string,
    preferences: InboxNotificationPreferences,
  ): void {
    const first = fresh[0]!;
    const single = fresh.length === 1;
    const href = workspaceProjectRoutes.task(slug, first.taskId);
    const headline = single
      ? inboxNotificationTitle(first.item.kind)
      : `${fresh.length} tasks need input`;

    if (preferences.system && (document.hidden || !document.hasFocus())) {
      try {
        // Keep task contents off the OS lock screen.
        const alert = new Notification('Provon inbox', {
          body: single
            ? 'Open Provon to see what happened and what to do next.'
            : `${fresh.length} tasks need input. Open Provon to see what to do next.`,
          tag: `provon-inbox-${first.item.id}`,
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
      description: single ? first.taskTitle : 'Open Provon to see what is in your inbox.',
      action: { label: single ? 'Open task' : 'Open first task', onClick: () => void goto(href) },
      duration: 12_000,
    });
  }

  function applyResult(target: InboxView, result: { items: InboxEntry[]; counts: InboxCounts }): void {
    itemsByView[target] = result.items;
    counts = result.counts;
    loadedViews[target] = true;
    nowMs = Date.now();
  }

  function snapshotState(): {
    itemsByView: Record<InboxView, InboxEntry[]>;
    counts: InboxCounts;
  } {
    return {
      itemsByView: {
        inbox: [...itemsByView.inbox],
        snoozed: [...itemsByView.snoozed],
        archived: [...itemsByView.archived],
      },
      counts: { ...counts },
    };
  }

  function restoreSnapshot(snapshot: {
    itemsByView: Record<InboxView, InboxEntry[]>;
    counts: InboxCounts;
  }): void {
    itemsByView = snapshot.itemsByView;
    counts = snapshot.counts;
  }

  async function reload(target: InboxView): Promise<void> {
    const result = await listInbox(apiClient.withProject(projectId), target);
    applyResult(target, result);
  }

  async function refreshCurrentViews(): Promise<void> {
    const client = apiClient.withProject(projectId);
    const currentView = view;
    const [inboxResult, viewResult] = await Promise.all([
      listInbox(client, 'inbox'),
      currentView === 'inbox' ? Promise.resolve(null) : listInbox(client, currentView),
    ]);
    applyResult('inbox', inboxResult);
    if (viewResult) applyResult(currentView, viewResult);
    failed = false;
  }

  async function retryLoad(): Promise<void> {
    failed = false;
    try {
      await refreshCurrentViews();
    } catch {
      failed = true;
    }
  }

  async function selectView(next: InboxView): Promise<void> {
    view = next;
    activeKey = null;
    openSnoozeKey = null;
    try {
      await reload(next);
      failed = false;
    } catch {
      failed = true;
    }
  }

  function openEntry(entry: InboxEntry): void {
    const key = inboxEntryKey(entry);
    open = false;
    openSnoozeKey = null;
    if (view === 'inbox' && !entry.read) {
      itemsByView.inbox = itemsByView.inbox.map((candidate) =>
        inboxEntryKey(candidate) === key ? { ...candidate, read: true } : candidate,
      );
      counts = { ...counts, unread: Math.max(0, counts.unread - 1) };
      void setInboxItemRead(
        apiClient.withProject(projectId),
        entry.taskId,
        entry.item.id,
        true,
      ).catch(() => {
        // Opening the task still works if the read receipt fails.
      });
    }
    void goto(taskHref(entry.taskId));
  }

  async function runOptimistic(
    applyOptimistic: () => void,
    commit: () => Promise<unknown>,
    onSuccess?: () => void,
  ): Promise<void> {
    const previous = snapshotState();
    pendingMutations += 1;
    applyOptimistic();
    try {
      await commit();
      onSuccess?.();
    } catch (error) {
      restoreSnapshot(previous);
      toast.error('Could not update the inbox', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred',
      });
    } finally {
      pendingMutations -= 1;
    }
  }

  function removeFromView(target: InboxView, key: string): void {
    itemsByView[target] = itemsByView[target].filter((candidate) => inboxEntryKey(candidate) !== key);
  }

  function readEntry(entry: InboxEntry, read: boolean): Promise<void> {
    const key = inboxEntryKey(entry);
    return runOptimistic(
      () => {
        itemsByView.inbox = itemsByView.inbox.map((candidate) =>
          inboxEntryKey(candidate) === key ? { ...candidate, read } : candidate,
        );
        counts = {
          ...counts,
          unread: Math.max(0, counts.unread + (read ? -1 : 1)),
        };
      },
      () => setInboxItemRead(apiClient.withProject(projectId), entry.taskId, entry.item.id, read),
    );
  }

  function undoMutation(
    originProjectId: string,
    revert: () => Promise<unknown>,
  ): void {
    void revert()
      .then(() => {
        if (projectId === originProjectId) return refreshCurrentViews();
        return undefined;
      })
      .catch((error: unknown) => {
        toast.error('Could not undo the inbox change', {
          description: error instanceof Error ? error.message : 'An unexpected error occurred',
        });
      });
  }

  function snoozeEntry(entry: InboxEntry, preset: InboxSnoozePreset): Promise<void> {
    const key = inboxEntryKey(entry);
    const sourceView = view;
    const originProjectId = projectId;
    openSnoozeKey = null;
    const returnLabel = formatSnoozeReturnLabel(preset.until, Date.now());
    return runOptimistic(
      () => {
        removeFromView(sourceView, key);
        counts = {
          ...counts,
          [sourceView]: Math.max(0, counts[sourceView] - 1),
          unread:
            sourceView === 'inbox' && !entry.read ? Math.max(0, counts.unread - 1) : counts.unread,
          snoozed: counts.snoozed + 1,
        };
        if (activeKey === key) activeKey = null;
      },
      () =>
        snoozeInboxItem(
          apiClient.withProject(originProjectId),
          entry.taskId,
          entry.item.id,
          preset.until,
        ),
      () => {
        toast(`Snoozed "${truncateTitle(entry.taskTitle)}"`, {
          description: returnLabel,
          duration: 6_000,
          action: {
            label: 'Undo',
            onClick: () =>
              undoMutation(originProjectId, () =>
                snoozeInboxItem(
                  apiClient.withProject(originProjectId),
                  entry.taskId,
                  entry.item.id,
                  null,
                ),
              ),
          },
        });
      },
    );
  }

  function unsnoozeEntry(entry: InboxEntry): Promise<void> {
    const key = inboxEntryKey(entry);
    const originProjectId = projectId;
    return runOptimistic(
      () => {
        removeFromView('snoozed', key);
        counts = {
          ...counts,
          snoozed: Math.max(0, counts.snoozed - 1),
          inbox: counts.inbox + 1,
          unread: entry.read ? counts.unread : counts.unread + 1,
        };
        if (activeKey === key) activeKey = null;
      },
      () => snoozeInboxItem(apiClient.withProject(originProjectId), entry.taskId, entry.item.id, null),
      () => {
        if (projectId === originProjectId) void reload('inbox').catch(() => {});
      },
    );
  }

  function archiveEntry(entry: InboxEntry, archived: boolean): Promise<void> {
    const key = inboxEntryKey(entry);
    const sourceView = view;
    const originProjectId = projectId;
    return runOptimistic(
      () => {
        removeFromView(sourceView, key);
        if (archived) {
          counts = {
            ...counts,
            [sourceView]: Math.max(0, counts[sourceView] - 1),
            unread:
              sourceView === 'inbox' && !entry.read
                ? Math.max(0, counts.unread - 1)
                : counts.unread,
            archived: counts.archived + 1,
          };
        } else {
          counts = {
            ...counts,
            archived: Math.max(0, counts.archived - 1),
            inbox: counts.inbox + 1,
            unread: entry.read ? counts.unread : counts.unread + 1,
          };
        }
        if (activeKey === key) activeKey = null;
      },
      () =>
        setInboxItemArchived(
          apiClient.withProject(originProjectId),
          entry.taskId,
          entry.item.id,
          archived,
        ),
      () => {
        if (archived) {
          toast(`Archived "${truncateTitle(entry.taskTitle)}"`, {
            duration: 6_000,
            action: {
              label: 'Undo',
              onClick: () =>
                undoMutation(originProjectId, () =>
                  setInboxItemArchived(
                    apiClient.withProject(originProjectId),
                    entry.taskId,
                    entry.item.id,
                    false,
                  ),
                ),
            },
          });
        } else if (projectId === originProjectId) {
          void reload('inbox').catch(() => {});
        }
      },
    );
  }

  async function markAllRead(): Promise<void> {
    const originProjectId = projectId;
    const targets = itemsByView.inbox
      .filter((entry) => !entry.read)
      .map((entry) => ({ taskId: entry.taskId, itemId: entry.item.id }));
    if (targets.length === 0 || bulkBusy) return;
    bulkBusy = true;
    try {
      await runOptimistic(
        () => {
          itemsByView.inbox = itemsByView.inbox.map((entry) => ({ ...entry, read: true }));
          counts = { ...counts, unread: 0 };
        },
        () => setInboxItemsRead(apiClient.withProject(originProjectId), targets, true),
        () => {
          toast(`Marked ${targets.length} ${targets.length === 1 ? 'item' : 'items'} as read`, {
            duration: 5_000,
            action: {
              label: 'Undo',
              onClick: () =>
                undoMutation(originProjectId, () =>
                  setInboxItemsRead(apiClient.withProject(originProjectId), targets, false),
                ),
            },
          });
        },
      );
    } finally {
      bulkBusy = false;
    }
  }

  async function archiveRead(): Promise<void> {
    const originProjectId = projectId;
    const targets = itemsByView.inbox
      .filter((entry) => entry.read)
      .map((entry) => ({ taskId: entry.taskId, itemId: entry.item.id }));
    if (targets.length === 0 || bulkBusy) return;
    bulkBusy = true;
    try {
      await runOptimistic(
        () => {
          itemsByView.inbox = itemsByView.inbox.filter((entry) => !entry.read);
          counts = {
            ...counts,
            inbox: itemsByView.inbox.length,
            archived: counts.archived + targets.length,
          };
          activeKey = null;
        },
        () => setInboxItemsArchived(apiClient.withProject(originProjectId), targets, true),
        () => {
          toast(`Archived ${targets.length} read ${targets.length === 1 ? 'item' : 'items'}`, {
            duration: 6_000,
            action: {
              label: 'Undo',
              onClick: () =>
                undoMutation(originProjectId, () =>
                  setInboxItemsArchived(apiClient.withProject(originProjectId), targets, false),
                ),
            },
          });
        },
      );
    } finally {
      bulkBusy = false;
    }
  }

  function handlePopoverKeydown(event: KeyboardEvent): void {
    if (openSnoozeKey !== null) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable)
    ) {
      return;
    }
    const items = visibleItems;
    if (items.length === 0) return;

    const currentIndex = activeKey
      ? items.findIndex((entry) => inboxEntryKey(entry) === activeKey)
      : -1;
    const current = currentIndex >= 0 ? items[currentIndex] : null;
    const lowerKey = event.key.toLowerCase();

    if (event.key === 'ArrowDown' || lowerKey === 'j') {
      event.preventDefault();
      const nextIndex = currentIndex < items.length - 1 ? currentIndex + 1 : 0;
      const nextEntry = items[nextIndex]!;
      activeKey = inboxEntryKey(nextEntry);
      document
        .querySelector<HTMLElement>(`[data-inbox-row="${CSS.escape(activeKey)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (event.key === 'ArrowUp' || lowerKey === 'k') {
      event.preventDefault();
      const prevIndex = currentIndex > 0 ? currentIndex - 1 : items.length - 1;
      const prevEntry = items[prevIndex]!;
      activeKey = inboxEntryKey(prevEntry);
      document
        .querySelector<HTMLElement>(`[data-inbox-row="${CSS.escape(activeKey)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (!current) return;
    if (event.key === 'Enter' && target?.closest('button, a, [role="tab"]') === null) {
      event.preventDefault();
      openEntry(current);
      return;
    }
    if (lowerKey === 'u' && view === 'inbox') {
      event.preventDefault();
      void readEntry(current, !current.read);
      return;
    }
    if (lowerKey === 'e') {
      event.preventDefault();
      if (view === 'archived') {
        void archiveEntry(current, false);
      } else {
        void archiveEntry(current, true);
      }
      return;
    }
    if (lowerKey === 'h' && view === 'inbox') {
      event.preventDefault();
      snoozePresets = inboxSnoozePresets(Date.now());
      openSnoozeKey = inboxEntryKey(current);
    }
  }

  $effect(() => {
    const currentOpen = open;
    if (!currentOpen) {
      openSnoozeKey = null;
      return;
    }
    nowMs = Date.now();
    untrack(() => {
      void refreshCurrentViews().catch(() => {
        failed = true;
      });
    });
  });

  $effect(() => {
    const project = projectId;
    const slug = projectSlug;
    const user = userId;
    const projectKey = `${project}:${user}`;
    if (lastProjectKey !== projectKey) {
      lastProjectKey = projectKey;
      view = 'inbox';
      activeKey = null;
      openSnoozeKey = null;
      itemsByView = { inbox: [], snoozed: [], archived: [] };
      counts = { inbox: 0, unread: 0, snoozed: 0, archived: 0 };
      loadedViews = { inbox: false, snoozed: false, archived: false };
      failed = false;
    }

    const client = apiClient.withProject(project);
    const seenKey = `provon:inbox-seen:${project}:${user}`;
    const seen = new Set<string>();
    let stopped = false;
    let inflight = false;

    async function refresh(): Promise<void> {
      if (stopped || inflight) return;
      inflight = true;
      try {
        const currentView = untrack(() => view);
        const [inboxResult, preferenceResult, viewResult] = await Promise.all([
          listInbox(client, 'inbox'),
          getInboxNotificationPreferences(client),
          currentView === 'inbox' ? Promise.resolve(null) : listInbox(client, currentView),
        ]);
        if (stopped || pendingMutations > 0) return;
        applyResult('inbox', inboxResult);
        if (viewResult) applyResult(currentView, viewResult);
        failed = false;
        try {
          const stored: unknown = JSON.parse(localStorage.getItem(seenKey) ?? '[]');
          if (Array.isArray(stored)) {
            for (const id of stored) if (typeof id === 'string') seen.add(id);
          }
        } catch {
          // The current tab can still deduplicate when storage is unavailable.
        }
        const preferences = preferenceResult.preferences;
        const fresh = freshInboxEntries(inboxResult.items, {
          seen,
          kinds: preferences.kinds,
          cutoff: Date.now() - noticeMaxAgeMs,
        });
        if (!fresh.length) return;
        for (const { item } of fresh) seen.add(item.id);
        try {
          localStorage.setItem(seenKey, JSON.stringify([...seen].slice(-400)));
        } catch {
          // Alert even if the browser cannot persist the seen set.
        }
        showNotice(fresh, slug, preferences);
      } catch {
        if (!stopped && pendingMutations === 0) failed = true;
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
        class="relative size-8 shrink-0 rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-foreground"
        aria-label={unreadCount > 0 ? `Inbox, ${unreadCount} unread` : 'Inbox'}
        title="Inbox"
      >
        <Bell class="size-4" />
        {#if unreadCount > 0}
          <span
            class="absolute -end-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-micro font-semibold leading-none text-destructive-foreground tabular-nums ring-2 ring-sidebar"
          >
            {badgeText}
          </span>
        {/if}
      </Button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content
    align="start"
    side="top"
    sideOffset={8}
    collisionPadding={12}
    class="z-(--z-shell-overlay) flex h-[min(22rem,var(--bits-popover-content-available-height))] w-[min(22rem,calc(100vw-1rem))] flex-col gap-0 overflow-hidden p-0 shadow-overlay"
    onkeydown={handlePopoverKeydown}
  >
    <div class="flex shrink-0 items-center justify-between gap-2 px-3.5 pb-1 pt-3">
      <h2 class="m-0 text-label font-semibold text-foreground">Inbox</h2>
      <div class="flex items-center gap-0.5">
        {#if view === 'inbox' && unreadCount > 0}
          <button
            type="button"
            class="inline-flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:opacity-50"
            aria-label="Mark all read"
            title="Mark all read"
            disabled={bulkBusy}
            onclick={() => void markAllRead()}
          >
            <CheckCheck class="size-4" aria-hidden="true" />
          </button>
        {/if}
        {#if view === 'inbox' && readCount > 0}
          <button
            type="button"
            class="inline-flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none disabled:opacity-50"
            aria-label="Archive read"
            title="Archive read"
            disabled={bulkBusy}
            onclick={() => void archiveRead()}
          >
            <Archive class="size-4" aria-hidden="true" />
          </button>
        {/if}
        <button
          type="button"
          class="inline-flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
          aria-label="Inbox notifications"
          title="Inbox notifications"
          onclick={() => {
            open = false;
            openSettings(projectSettingsHref(projectSlug, 'notifications'));
          }}
        >
          <Settings class="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div class="flex shrink-0 items-center gap-4 px-3.5 pb-1" role="tablist" aria-label="Inbox views">
      {#each tabs as tab (tab.view)}
        {@const selected = view === tab.view}
        {@const count = tabCount(tab.view)}
        <button
          type="button"
          role="tab"
          aria-selected={selected}
          aria-controls={`inbox-panel-${tab.view}`}
          class={cn(
            'inline-flex h-7 items-center gap-1 text-caption font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none',
            selected ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
          )}
          onclick={() => void selectView(tab.view)}
        >
          <span>{tab.label}</span>
          {#if count > 0}
            <span class="text-micro tabular-nums text-muted-foreground">
              {formatInboxBadgeCount(count)}
            </span>
          {/if}
        </button>
      {/each}
    </div>

    <div
      id={`inbox-panel-${view}`}
      role="tabpanel"
      class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-2"
    >
      {#if failed && visibleItems.length > 0}
        <div
          class="mx-1 mb-1 flex items-center justify-between gap-2 rounded-lg bg-destructive-muted px-2.5 py-1.5 text-caption text-destructive-muted-foreground"
          role="alert"
        >
          <span class="min-w-0 truncate">Couldn't refresh.</span>
          <button
            type="button"
            class="shrink-0 font-medium underline underline-offset-2 hover:opacity-80"
            onclick={() => void retryLoad()}
          >
            Retry
          </button>
        </div>
      {/if}

      {#if isInitialLoading}
        <div class="flex flex-col gap-1 px-0.5 py-1" aria-label="Loading inbox">
          {#each [0, 1, 2] as index (index)}
            <div class="flex items-center gap-2.5 rounded-lg px-2 py-2">
              <Skeleton class="size-4 shrink-0 rounded" />
              <div class="flex min-w-0 flex-1 flex-col gap-1.5">
                <Skeleton class="h-3.5 w-3/4 rounded" />
                <Skeleton class="h-3 w-1/2 rounded" />
              </div>
            </div>
          {/each}
        </div>
      {:else if failed && visibleItems.length === 0}
        <div class="flex h-full flex-col items-center justify-center gap-2 px-4 text-center" role="alert">
          <p class="m-0 text-caption text-muted-foreground">Couldn't load inbox</p>
          <Button type="button" variant="outline" size="sm" class="h-7 text-caption" onclick={() => void retryLoad()}>
            Retry
          </Button>
        </div>
      {:else if visibleItems.length === 0}
        <div class="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
          <p class="m-0 text-caption text-muted-foreground">
            {view === 'inbox'
              ? 'All caught up'
              : view === 'snoozed'
                ? 'No snoozed tasks'
                : 'No archived items'}
          </p>
          {#if view === 'inbox' && counts.snoozed > 0}
            <button
              type="button"
              class="inline-flex h-6 items-center gap-1 rounded-full bg-foreground/5 px-2.5 text-caption font-medium text-foreground transition-colors hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
              onclick={() => void selectView('snoozed')}
            >
              <Clock class="size-3" aria-hidden="true" />
              {counts.snoozed} snoozed
            </button>
          {/if}
        </div>
      {:else}
        <ul class="m-0 flex list-none flex-col gap-0.5 p-0">
          {#each visibleItems as entry (inboxEntryKey(entry))}
            {@const rowKey = inboxEntryKey(entry)}
            {@const KindIcon = KIND_ICONS[entry.item.kind]}
            {@const guidancePreview = inboxEntryGuidancePreview(entry)}
            {@const isUnread = view === 'inbox' && !entry.read}
            {@const isActive = activeKey === rowKey}
            {@const isSnoozeOpen = openSnoozeKey === rowKey}
            <li
              data-inbox-row={rowKey}
              class={cn(
                'group/row relative rounded-lg transition-colors',
                isActive || isSnoozeOpen ? 'bg-accent' : 'hover:bg-accent focus-within:bg-accent',
              )}
            >
              <a
                href={taskHref(entry.taskId)}
                title={`${entry.taskTitle} — ${entry.item.headline}`}
                onclick={(event) => {
                  event.preventDefault();
                  openEntry(entry);
                }}
                onfocus={() => (activeKey = rowKey)}
                class="flex min-w-0 items-start gap-2.5 rounded-lg px-2 py-2 no-underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
              >
                <span
                  class="relative mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted-foreground"
                  title={INBOX_KIND_META[entry.item.kind].label}
                >
                  <KindIcon class="size-4" aria-hidden="true" />
                  {#if isUnread}
                    <span
                      class="absolute -end-0.5 -top-0.5 size-1.5 rounded-full bg-info"
                      aria-label="Unread"
                    ></span>
                  {/if}
                </span>

                <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span class="flex min-w-0 items-baseline justify-between gap-2">
                    <span
                      class={cn(
                        'min-w-0 flex-1 truncate text-label leading-snug',
                        isUnread ? 'font-medium text-foreground' : 'font-normal text-muted-foreground',
                        view === 'inbox'
                          ? 'group-hover/row:pr-11 group-focus-within/row:pr-11 [@media(hover:none)]:pr-11'
                          : view === 'snoozed'
                            ? 'group-hover/row:pr-5 group-focus-within/row:pr-5 [@media(hover:none)]:pr-5'
                            : '',
                        isActive || isSnoozeOpen
                          ? view === 'inbox'
                            ? 'pr-11'
                            : view === 'snoozed'
                              ? 'pr-5'
                              : ''
                          : '',
                      )}
                    >
                      {entry.taskTitle}
                    </span>
                    <span
                      class={cn(
                        'shrink-0 text-micro tabular-nums text-muted-foreground transition-opacity',
                        isSnoozeOpen || isActive
                          ? 'opacity-0'
                          : 'group-hover/row:opacity-0 group-focus-within/row:opacity-0 [@media(hover:none)]:opacity-0',
                      )}
                      title={formatTaskListTime(entry.item.since)}
                    >
                      {formatTaskListAge(entry.item.since, nowMs)}
                    </span>
                  </span>

                  <span class="truncate text-caption text-muted-foreground">
                    {entry.item.headline}
                  </span>

                  {#if guidancePreview}
                    <span class="truncate text-caption text-foreground">
                      {guidancePreview}
                    </span>
                  {:else if view === 'snoozed' && entry.snoozedUntil !== null}
                    <span class="mt-0.5 inline-flex items-center gap-1 text-micro font-medium text-warning-muted-foreground">
                      <Clock class="size-3 shrink-0" aria-hidden="true" />
                      <span>{formatSnoozeReturnLabel(entry.snoozedUntil, nowMs)}</span>
                    </span>
                  {/if}
                </span>
              </a>

              <div
                class={cn(
                  'absolute end-1 top-1 flex items-center gap-0.5 rounded-full bg-popover transition-opacity',
                  isSnoozeOpen || isActive
                    ? 'pointer-events-auto opacity-100'
                    : 'pointer-events-none opacity-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100',
                )}
              >
                {#if view === 'inbox'}
                  <button
                    type="button"
                    class="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                    aria-label={entry.read ? 'Mark task as unread' : 'Mark task as read'}
                    title={entry.read ? 'Mark as unread (U)' : 'Mark as read (U)'}
                    onclick={() => void readEntry(entry, !entry.read)}
                  >
                    {#if entry.read}
                      <Mail class="size-3.5" aria-hidden="true" />
                    {:else}
                      <Check class="size-3.5" aria-hidden="true" />
                    {/if}
                  </button>
                  <DropdownMenu.Root
                    open={isSnoozeOpen}
                    onOpenChange={(nextOpen) => {
                      if (nextOpen) {
                        snoozePresets = inboxSnoozePresets(Date.now());
                        openSnoozeKey = rowKey;
                      } else if (openSnoozeKey === rowKey) {
                        openSnoozeKey = null;
                      }
                    }}
                  >
                    <DropdownMenu.Trigger>
                      {#snippet child({ props })}
                        <button
                          {...props}
                          type="button"
                          class="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none data-[state=open]:bg-foreground/10 data-[state=open]:text-foreground"
                          aria-label="Snooze task"
                          title="Snooze (H)"
                        >
                          <Clock class="size-3.5" aria-hidden="true" />
                        </button>
                      {/snippet}
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content align="end" sideOffset={4} class="w-56 p-1">
                      <div class="px-2 py-1 text-micro font-medium text-muted-foreground">
                        Snooze until
                      </div>
                      {#each snoozePresets as preset (preset.id)}
                        <DropdownMenu.Item
                          class="flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 text-label"
                          onclick={() => void snoozeEntry(entry, preset)}
                        >
                          <span>{preset.label}</span>
                          <span class="text-caption tabular-nums text-muted-foreground">
                            {preset.hint}
                          </span>
                        </DropdownMenu.Item>
                      {/each}
                    </DropdownMenu.Content>
                  </DropdownMenu.Root>
                  <button
                    type="button"
                    class="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                    aria-label="Archive task"
                    title="Archive (E)"
                    onclick={() => void archiveEntry(entry, true)}
                  >
                    <Archive class="size-3.5" aria-hidden="true" />
                  </button>
                {:else if view === 'snoozed'}
                  <button
                    type="button"
                    class="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                    aria-label="Move task back to inbox"
                    title="Move to inbox"
                    onclick={() => void unsnoozeEntry(entry)}
                  >
                    <RotateCcw class="size-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    class="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                    aria-label="Archive task"
                    title="Archive (E)"
                    onclick={() => void archiveEntry(entry, true)}
                  >
                    <Archive class="size-3.5" aria-hidden="true" />
                  </button>
                {:else}
                  <button
                    type="button"
                    class="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                    aria-label="Unarchive task"
                    title="Restore to inbox (E)"
                    onclick={() => void archiveEntry(entry, false)}
                  >
                    <ArchiveRestore class="size-3.5" aria-hidden="true" />
                  </button>
                {/if}
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </Popover.Content>
</Popover.Root>
