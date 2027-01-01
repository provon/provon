<script lang="ts">
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import CircleDot from '@lucide/svelte/icons/circle-dot';
  import Circle from '@lucide/svelte/icons/circle';
  import Building2 from '@lucide/svelte/icons/building-2';
  import Folder from '@lucide/svelte/icons/folder';
  import Info from '@lucide/svelte/icons/info';

  let {
    name,
    class: className = 'size-3.5 shrink-0',
  }: {
    name: 'connected' | 'circle' | 'circle-dot' | 'circle-alert' | 'info' | 'folder' | 'building';
    class?: string;
  } = $props();
</script>

{#if name === 'connected'}
  <CircleCheck class={className} aria-hidden="true" />
{:else if name === 'circle'}
  <Circle class={className} aria-hidden="true" />
{:else if name === 'circle-dot'}
  <CircleDot class={className} aria-hidden="true" />
{:else if name === 'circle-alert'}
  <CircleAlert class={className} aria-hidden="true" />
{:else if name === 'folder'}
  <Folder class={className} aria-hidden="true" />
{:else if name === 'building'}
  <Building2 class={className} aria-hidden="true" />
{:else}
  <Info class={className} aria-hidden="true" />
{/if}
