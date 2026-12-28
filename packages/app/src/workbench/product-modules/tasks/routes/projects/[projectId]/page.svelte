<script lang="ts">
  import { onDestroy } from 'svelte';
  import { page } from '$app/state';
  import { invalidate } from '$app/navigation';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import { setPageBreadcrumb } from '$lib/workspace/breadcrumbs';
  import TaskComposer from '../../../components/TaskComposer.svelte';
  import type { load } from './page';

  type PageData = Awaited<ReturnType<typeof load>>;

  let { data }: { data: PageData } = $props();

  $effect(() => {
    setPageBreadcrumb({ label: 'New task', pathname: page.url.pathname });
  });
  onDestroy(() => setPageBreadcrumb(null));
</script>

<svelte:head>
  <title>New task · Provon</title>
</svelte:head>

{#snippet errorAlert(message: string)}
  <div
    class="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive-muted px-3 py-2 text-label text-destructive-muted-foreground"
    role="alert"
  >
    <CircleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    <span class="min-w-0 flex-1">{message}</span>
  </div>
{/snippet}

<section class="mx-auto flex w-full max-w-3xl min-w-0 flex-1 flex-col justify-center gap-6">
  {#if data.runnersError}
    {@render errorAlert(data.runnersError)}
  {/if}

  {#if data.sourceFoldersError}
    {@render errorAlert(data.sourceFoldersError)}
  {/if}

  {#key data.projectId}
    <TaskComposer
      projectId={data.projectId}
      projectName={data.projectName}
      projectSlug={data.projectSlug}
      sourceFolderBindings={data.sourceFolderBindings}
      canConfigureSourceFolders={data.canConfigureSourceFolders}
      onSourceFoldersSaved={() => invalidate('provon:task-source-folders')}
      runners={data.runners}
      initialContextRefs={data.prefillFinding
        ? [{ kind: 'finding', id: data.prefillFinding.id, label: data.prefillFinding.label }]
        : []}
    />
  {/key}
</section>
