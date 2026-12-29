<script lang="ts">
  import type { ProjectMember } from '@provon/api/workbench/api-types';
  import { splitTaskMentions } from './task-thread';

  let {
    text,
    members = [],
  }: {
    text: string;
    members?: readonly ProjectMember[];
  } = $props();

  const segments = $derived(splitTaskMentions(text, members));
</script>

{#each segments as segment}
  {#if segment.mention}
    <span class="font-medium text-info">{segment.text}</span>
  {:else}
    {segment.text}
  {/if}
{/each}
