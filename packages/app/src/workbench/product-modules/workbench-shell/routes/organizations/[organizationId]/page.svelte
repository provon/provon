<script lang="ts">
  import type { WorkspaceProject } from '@provon/api/workbench/api-types';
  import PageHeader from '$lib/components/shell/PageHeader.svelte';
  import { Button } from '$lib/components/ui/button';
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import { organizationSettingsHref } from '../../../../settings/settings-route';
  import { openSettings } from '../../../../settings/settings-url';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import ProjectIcon from '$lib/components/workspace/ProjectIcon.svelte';
  import NewProjectDialog from '../../../components/workspace/NewProjectDialog.svelte';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import Plus from '@lucide/svelte/icons/plus';
  import Settings from '@lucide/svelte/icons/settings';

  let {
    data,
  }: {
    data: {
      organizationName: string;
      organizationSlug: string;
      projects: WorkspaceProject[];
    };
  } = $props();

  let createProjectDialogOpen = $state(false);

  const projectCountLabel = $derived(
    data.projects.length === 0
      ? undefined
      : data.projects.length === 1
        ? '1 project'
        : `${data.projects.length} projects`,
  );

  function openCreateProject(): void {
    createProjectDialogOpen = true;
  }
</script>

{#snippet emptyActions()}
  <Button onclick={openCreateProject}>
    <Plus class="size-4" />
    New project
  </Button>
{/snippet}

<section
  class="mx-auto flex w-full min-w-0 max-w-5xl flex-col gap-6"
  aria-label={`${data.organizationName} organization`}
>
  <PageHeader title={data.organizationName}>
    {#snippet meta()}
      {#if projectCountLabel}
        <span class="text-label text-muted-foreground">{projectCountLabel}</span>
      {/if}
    {/snippet}
    {#snippet actions()}
      <Button
        variant="outline"
        onclick={() => openSettings(organizationSettingsHref(data.organizationSlug, 'general'))}
      >
        <Settings class="size-3.5" />
        Settings
      </Button>
      <Button onclick={openCreateProject}>
        <Plus class="size-3.5" />
        New project
      </Button>
    {/snippet}
  </PageHeader>

  {#if data.projects.length > 0}
    <ul class="overflow-hidden rounded-xl border border-border/70 bg-card" aria-label="Projects">
      {#each data.projects as project (project.id)}
        <li class="border-b border-border-subtle last:border-b-0">
          <a
            href={workspaceProjectRoutes.dashboard(project.slug)}
            class="group flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none focus-visible:ring-inset"
          >
            <ProjectIcon seed={project.id} class="size-8" />
            <span class="min-w-0 flex-1 truncate text-body font-medium text-foreground">
              {project.name}
            </span>
            <ArrowUpRight
              class="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
              aria-hidden="true"
            />
          </a>
        </li>
      {/each}
    </ul>
  {:else}
    <EmptyState
      title="No projects yet"
      description="Create a project to start sending traces and configuring the gateway."
      actions={emptyActions}
    />
  {/if}
</section>

<NewProjectDialog bind:open={createProjectDialogOpen} />
