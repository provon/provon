<script lang="ts">
  import '$lib/styles/app.css';
  import { configuredBrowserApiOrigin } from '$lib/api/origin';
  import { installDesktopWindowDragRecall } from '$lib/desktop-window-drag';
  import NavigationProgress from '$lib/components/shell/NavigationProgress.svelte';
  import { Toaster } from '$lib/components/ui/sonner';
  import { ModeWatcher } from 'mode-watcher';

  let { children } = $props();
  const apiOrigin = configuredBrowserApiOrigin();

  $effect(() => installDesktopWindowDragRecall());
</script>

<svelte:head>
  <title>Provon</title>
  <meta
    name="description"
    content="Production evidence and repair-ready findings for AI agents."
  />
  {#if apiOrigin}
    <link rel="preconnect" href={apiOrigin} crossorigin="use-credentials" />
  {/if}
</svelte:head>

{@render children?.()}

<NavigationProgress />
<ModeWatcher />
<Toaster richColors />
