<script lang="ts">
  import { cn } from '$lib/utils';

  let { class: className = '' }: { class?: string } = $props();
</script>

<svg
  class={cn('task-progress-ring size-4 shrink-0', className)}
  viewBox="0 0 24 24"
  fill="none"
  aria-hidden="true"
>
  <circle cx="12" cy="12" r="8" stroke="currentColor" stroke-width="4" class="opacity-25" />
  <circle
    cx="12"
    cy="12"
    r="8"
    stroke="currentColor"
    stroke-width="4"
    pathLength="100"
    stroke-dasharray="25 75"
  />
</svg>

<style>
  .task-progress-ring {
    transform-origin: center;
    animation: task-progress-ring 1.2s linear infinite;
  }

  @keyframes task-progress-ring {
    from {
      transform: rotate(82deg);
    }

    to {
      transform: rotate(442deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .task-progress-ring {
      animation: none;
      transform: rotate(82deg);
    }
  }
</style>
