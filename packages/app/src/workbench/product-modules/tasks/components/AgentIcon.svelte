<script lang="ts">
  import Bot from '@lucide/svelte/icons/bot';
  import { desktopAgentDefinition } from '$lib/desktop-agents/catalog';

  let { agent, class: className = 'size-3.5' }: { agent: string; class?: string } = $props();

  const definition = $derived(desktopAgentDefinition(agent));
</script>

{#if definition.icon}
  <img src={definition.icon} alt="" class="{className} shrink-0" draggable="false" />
{:else}
  <Bot class="{className} shrink-0 text-muted-foreground" aria-hidden="true" />
{/if}
