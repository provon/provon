<script lang="ts">
  import type { AgentTaskRun } from '@provon/tasks/tasks';
  import { formatRunDuration } from './task-view';
  import TaskProgressRing from './TaskProgressRing.svelte';

  let {
    run,
  }: {
    run: Pick<AgentTaskRun, 'status' | 'started_at' | 'dispatched_at'>;
  } = $props();

  let now = $state(Date.now());

  $effect(() => {
    if (run.status !== 'running' && run.status !== 'dispatched') return;
    now = Date.now();
    const timer = setInterval(() => {
      now = Date.now();
    }, 1_000);
    return () => clearInterval(timer);
  });

  const label = $derived.by(() => {
    if (run.status === 'queued') return 'Waiting for a runner…';
    const since = run.status === 'running' ? run.started_at ?? run.dispatched_at : run.dispatched_at;
    const elapsed = since !== null && since !== undefined ? Math.max(1_000, now - since) : null;
    if (run.status === 'dispatched') {
      return elapsed !== null ? `Starting for ${formatRunDuration(elapsed)}` : 'Starting';
    }
    return elapsed !== null ? `Working for ${formatRunDuration(elapsed)}` : 'Working';
  });
</script>

<div
  class="flex items-center gap-2 py-0.5 text-label text-muted-foreground"
  role="status"
  aria-live="polite"
  aria-atomic="true"
>
  <TaskProgressRing class="size-3.5" />
  <span class="task-running-pulse font-medium tabular-nums">{label}</span>
</div>

<style>
  .task-running-pulse {
    animation: task-running-pulse 1.4s ease-in-out infinite alternate;
  }

  @keyframes task-running-pulse {
    from {
      opacity: 0.55;
    }

    to {
      opacity: 1;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .task-running-pulse {
      animation: none;
    }
  }
</style>
