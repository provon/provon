<script lang="ts">
  import type { Snippet } from 'svelte';

  let { children, viewportBound = false, fullBleed = false } = $props<{
    children: Snippet;
    viewportBound?: boolean;
    fullBleed?: boolean;
  }>();
</script>

<div class="entry-page-layout" class:viewport-bound={viewportBound} class:full-bleed={fullBleed}>
  <div class="window-drag-band" data-window-drag aria-hidden="true"></div>
  {@render children()}
</div>

<style>
  :global(html:has(.entry-page-layout)) {
    height: auto;
    min-height: 100%;
    overflow-y: auto;
    background: var(--page-background);
  }

  :global(body:has(.entry-page-layout)) {
    height: auto;
    min-height: 100svh;
    overflow: visible;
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

  /* Desktop window chrome: entry pages have no top bar, so a fixed top band
     keeps the frameless window draggable and the content clears the traffic
     lights. Browser deployments never set data-platform. */
  .window-drag-band {
    display: none;
  }

  :global(html[data-platform]) .window-drag-band {
    display: block;
    position: fixed;
    inset: 0 0 auto;
    height: var(--provon-titlebar-height, 44px);
    -webkit-app-region: drag;
  }

  :global(html[data-platform][data-fullscreen]) .window-drag-band {
    display: none;
  }

  :global(html[data-platform]) .entry-page-layout {
    padding-top: max(28px, var(--provon-titlebar-height, 0px), env(safe-area-inset-top));
    padding-bottom: max(28px, var(--provon-titlebar-height, 0px), env(safe-area-inset-bottom));
  }

  @media (max-height: 760px) {
    .entry-page-layout {
      gap: 12px;
      padding:
        max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right))
        max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
    }

    :global(html[data-platform]) .entry-page-layout {
      padding-bottom: max(16px, env(safe-area-inset-bottom));
    }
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

  /* Full-bleed pages own their padding and safe areas (e.g. the split sign-in
     surface) while keeping the shared window drag band and scroll behaviour. */
  .entry-page-layout.full-bleed {
    gap: 0;
    padding: 0;
    align-items: stretch;
    justify-content: flex-start;
  }

  :global(html[data-platform]) .entry-page-layout.full-bleed {
    padding: 0;
  }
</style>
