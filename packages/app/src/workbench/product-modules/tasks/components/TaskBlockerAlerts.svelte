<script lang="ts">
  import { goto } from '$app/navigation';
  import { toast } from 'svelte-sonner';
  import { apiClient } from '$lib/api/browser-client';
  import { listTaskBlockers } from '$lib/api/tasks';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { taskNotificationsEnabled } from './task-alert-preferences';
  import type { TaskBlockerNotice } from '@provon/checks/task-blocker';

  let { projectId, projectSlug, userId }: { projectId: string; projectSlug: string; userId: string } = $props();
  const intervalMs = 15_000;
  const noticeMaxAgeMs = 24 * 60 * 60 * 1000;

  function showNotice(tasks: TaskBlockerNotice[], slug: string, useSystem: boolean): void {
    const first = tasks[0]!;
    const href = tasks.length === 1
      ? workspaceProjectRoutes.task(slug, first.taskId, { hash: 'task-blocker' })
      : workspaceProjectRoutes.tasks(slug);
    const headline = tasks.length === 1 ? first.blocker.title : `${tasks.length} of your tasks need attention`;
    const single = tasks.length === 1;
    const progress = single && first.blocker.localCommit
      ? `Local commit ${first.blocker.localCommit.slice(0, 12)} recorded.`
      : single && first.blocker.sessionRecorded
        ? 'Agent session recorded.'
        : null;
    if (useSystem && (document.hidden || !document.hasFocus())) {
      try {
        // Keep task contents off the OS lock screen.
        const alert = new Notification('A Provon task needs attention', {
          body: progress
            ? 'A checkpoint was recorded. Open Provon to continue.'
            : 'Open Provon to see what happened and how to continue.',
          tag: `provon-task-${first.blocker.id}`,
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
    if (single && href.split('#')[0] === window.location.pathname && document.hasFocus()) return;
    toast(headline, {
      description: single
        ? [first.taskTitle, progress].filter(Boolean).join(' · ')
        : 'Open Tasks to see what is blocking them.',
      action: { label: single ? 'Open task' : 'Open Tasks', onClick: () => void goto(href) },
      duration: 12_000,
    });
  }

  $effect(() => {
    const project = projectId;
    const slug = projectSlug;
    const user = userId;
    const client = apiClient.withProject(project);
    const seenKey = `provon:seen-task-blockers:${project}:${user}`;
    const seen = new Set<string>();
    let stopped = false;
    let inflight = false;

    async function refresh() {
      if (stopped || inflight) return;
      inflight = true;
      try {
        const result = await listTaskBlockers(client);
        if (stopped) return;
        try {
          const stored: unknown = JSON.parse(localStorage.getItem(seenKey) ?? '[]');
          if (Array.isArray(stored)) for (const id of stored) if (typeof id === 'string') seen.add(id);
        } catch {
          // The current tab can still deduplicate when storage is unavailable.
        }
        const cutoff = Date.now() - noticeMaxAgeMs;
        const fresh = result.tasks.filter(({ blocker }) => blocker.since >= cutoff && !seen.has(blocker.id));
        if (!fresh.length) return;
        for (const { blocker } of fresh) seen.add(blocker.id);
        try {
          localStorage.setItem(seenKey, JSON.stringify([...seen].slice(-400)));
        } catch {
          // Alert even if the browser cannot persist the seen set.
        }
        showNotice(fresh, slug, typeof Notification !== 'undefined' &&
          Notification.permission === 'granted' && taskNotificationsEnabled(project, user));
      } catch {
        // A temporary network/session error doesn't invalidate any task state.
      } finally {
        inflight = false;
      }
    }

    void refresh();
    const timer = setInterval(() => void refresh(), intervalMs);
    const refreshOnFocus = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', refreshOnFocus);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshOnFocus);
    };
  });
</script>
