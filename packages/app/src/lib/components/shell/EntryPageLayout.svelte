<script lang="ts">
  import type { Snippet } from 'svelte';

  let { children, viewportBound = false } = $props<{
    children: Snippet;
    viewportBound?: boolean;
  }>();
</script>

<div class="entry-page-layout" class:viewport-bound={viewportBound}>
  {@render children()}
</div>

<style>
  :global(html:has(.entry-page-layout)),
  :global(body:has(.entry-page-layout)) {
    min-height: 100%;
    background: var(--page-background);
  }

  .entry-page-layout {
    box-sizing: border-box;
    width: 100%;
    min-height: 100svh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 20px;
    padding:
      max(28px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right))
      max(28px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
    background: var(--page-background);
    color: var(--foreground);
    font-family: var(--font-sans);
  }

  .entry-page-layout.viewport-bound {
    height: 100svh;
    min-height: 0;
  }

  @media (max-height: 640px) {
    .entry-page-layout {
      justify-content: flex-start;
    }

    .entry-page-layout.viewport-bound {
      padding-top: max(12px, env(safe-area-inset-top));
      padding-bottom: max(12px, env(safe-area-inset-bottom));
    }
  }
</style>
