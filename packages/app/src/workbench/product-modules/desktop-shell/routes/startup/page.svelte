<script lang="ts">
  import ProvonOrbitalVisual from '$lib/components/brand/ProvonOrbitalVisual.svelte';
</script>

<svelte:head>
  <title>Provon</title>
</svelte:head>

<div class="drag-band" data-window-drag aria-hidden="true"></div>
<main class="splash" aria-label="Provon">
  <ProvonOrbitalVisual animateMark />
</main>

<style>
  :global(html, body) {
    height: 100%;
    margin: 0;
    overflow: hidden;
    background: #09090c;
  }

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

  .splash {
    position: fixed;
    inset: 0;
    overflow: hidden;
    background: #09090c;
  }
</style>
