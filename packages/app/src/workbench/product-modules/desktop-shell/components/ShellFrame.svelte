<script lang="ts">
  import type { Snippet } from 'svelte';

  let {
    variant,
    children,
  }: {
    variant: 'centered' | 'form' | 'agents';
    children: Snippet;
  } = $props();
</script>

<div class="drag-band" data-window-drag aria-hidden="true"></div>
<div class="shell-frame {variant}">
  {@render children()}
</div>

<style>
  .drag-band {
    display: none;
  }

  :global(html[data-platform]) .drag-band {
    display: block;
    position: fixed;
    inset: 0 0 auto;
    z-index: var(--z-overlay);
    height: var(--provon-titlebar-height, 44px);
    -webkit-app-region: drag;
  }

  :global(html[data-platform][data-fullscreen]) .drag-band {
    display: none;
  }

  .shell-frame {
    box-sizing: border-box;
    width: 100%;
    background: var(--background);
    color: var(--foreground);
    font-family: var(--font-sans);
    cursor: default;
    -webkit-user-select: none;
    user-select: none;
  }

  .centered {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100svh;
    padding: 24px;
  }

  .form {
    display: flex;
    flex-direction: column;
    min-height: 100svh;
    padding: 24px;
  }

  .agents {
    display: flex;
    flex-direction: column;
    height: 100svh;
    padding: 20px 24px;
    overflow: hidden;
  }

  :global(html[data-platform]) .centered,
  :global(html[data-platform]) .form {
    padding-top: max(24px, var(--provon-titlebar-height, 0px));
  }

  :global(html[data-platform]) .agents {
    padding-top: var(--provon-titlebar-height, 44px);
  }

  :global(html[data-platform][data-fullscreen]) .centered,
  :global(html[data-platform][data-fullscreen]) .form {
    padding-top: 24px;
  }

  :global(html[data-platform][data-fullscreen]) .agents {
    padding-top: 20px;
  }

  @media (max-height: 640px) {
    .centered {
      justify-content: flex-start;
    }
  }
</style>
