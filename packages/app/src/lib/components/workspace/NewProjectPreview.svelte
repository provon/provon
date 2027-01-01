<script lang="ts">
  import ProjectIcon from './ProjectIcon.svelte';
  import { projectDestinationPreview, projectPreviewTitle } from '$lib/workspace/new-project-form';

  let {
    name,
    organizationName,
    meta = '',
  }: {
    name: string;
    organizationName: string | null;
    meta?: string;
  } = $props();
</script>

<div class="rounded-lg border border-border/70 bg-muted/30 px-3 py-2.5">
  <div class="flex items-start gap-2.5">
    <ProjectIcon
      seed={`preview:${name.trim().toLowerCase() || organizationName || 'new-project'}`}
      class="mt-0.5 size-6"
    />
    <div class="min-w-0 flex-1">
      <p class="truncate text-body font-medium text-foreground">{projectPreviewTitle(name)}</p>
      <p class="mt-0.5 truncate text-label text-muted-foreground">
        {projectDestinationPreview(organizationName, name)}
      </p>
      {#if meta}
        <p class="mt-0.5 text-caption text-muted-foreground">{meta}</p>
      {/if}
    </div>
  </div>
</div>
