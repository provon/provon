<script lang="ts">
  import '$lib/styles/app.css';
  import { page } from '$app/state';
  import { installDesktopWindowDragRecall } from '$lib/desktop-window-drag';
  import type { Snippet } from 'svelte';

  let { children }: { children: Snippet } = $props();
  const forcedDark = $derived((page.url.pathname as string) === '/startup');

  $effect(() => installDesktopWindowDragRecall());

  $effect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = (): void => {
      const dark = forcedDark || media.matches;
      document.documentElement.classList.toggle('dark', dark);
      document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  });
</script>

<svelte:head>
  <title>Provon</title>
</svelte:head>

{@render children()}
