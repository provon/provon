<script lang="ts">
  import { navigating } from '$app/state';

  const SHOW_DELAY_MS = 150;

  let visible = $state(false);

  $effect(() => {
    if (!navigating.to) {
      visible = false;
      return;
    }

    const timer = window.setTimeout(() => {
      visible = true;
    }, SHOW_DELAY_MS);
    return () => window.clearTimeout(timer);
  });
</script>

{#if visible}
  <div
    class="fixed inset-x-0 top-0 z-(--z-progress) h-0.5 overflow-hidden bg-primary/15"
    role="progressbar"
    aria-label="Loading page"
  >
    <div class="navigation-progress-indicator h-full w-1/3 bg-primary"></div>
  </div>
{/if}

<style>
  .navigation-progress-indicator {
    animation: navigation-progress 1.1s ease-in-out infinite;
  }

  @keyframes navigation-progress {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(400%);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .navigation-progress-indicator {
      width: 100%;
      animation: none;
    }
  }
</style>
