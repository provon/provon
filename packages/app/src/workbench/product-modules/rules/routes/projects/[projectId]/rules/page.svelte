<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import { Button } from '$lib/components/ui/button';
  import RulesWorkspace from '../../../../RulesWorkspace.svelte';
  import type { load } from './page';

  type PageData = Awaited<ReturnType<typeof load>>;
  let { data }: { data: PageData } = $props();

  function retry(): void {
    void goto(page.url, { invalidateAll: true });
  }
</script>

<svelte:head>
  <title>Rules · Provon</title>
</svelte:head>

{#if data.rulesLoadError || !data.rulesDocument}
  <div class="flex flex-col items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-6">
    <p class="flex items-center gap-2 text-body font-medium text-destructive" role="alert">
      <CircleAlert class="size-4" />
      Rules could not be loaded
    </p>
    <p class="text-label text-muted-foreground">
      {data.rulesLoadError ?? 'The unified rules document is unavailable.'}
    </p>
    <Button variant="outline" size="sm" onclick={retry}>
      Retry
    </Button>
  </div>
{:else}
  {@const rulesDocument = data.rulesDocument}
  {#key data.projectId}
    <RulesWorkspace data={{ ...data, rulesDocument }} />
  {/key}
{/if}
