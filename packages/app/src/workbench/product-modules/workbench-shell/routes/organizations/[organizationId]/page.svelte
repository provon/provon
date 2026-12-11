<script lang="ts">
  import { goto } from '$app/navigation';
  import type { WorkspaceProject } from '@provon/api/workbench/api-types';
  import PageHeader from '$lib/components/shell/PageHeader.svelte';
  import { Button } from '$lib/components/ui/button';
  import EmptyState from '$lib/components/ui/empty-state/EmptyState.svelte';
  import { organizationSettingsHref } from '../../../../settings/settings-route';
  import { openSettings } from '../../../../settings/settings-url';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { capacityGate } from '$lib/workspace/capacity-gate';
  import { setActiveProject, type Project } from '$lib/workspace/state';
  import { cn, identityTileClass } from '$lib/utils';
  import CreateProjectDialog from '../../../components/workspace/CreateProjectDialog.svelte';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import GalleryVerticalEnd from '@lucide/svelte/icons/gallery-vertical-end';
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

  const projectGate = $derived($capacityGate);
  const projectBlocked = $derived(!projectGate.canCreateProject);
  const newProjectLabel = $derived(projectBlocked ? 'Upgrade to add a project' : 'New project');
  const emptyActionLabel = $derived(projectBlocked ? 'Upgrade to add a project' : 'Create project');

  const projectCountLabel = $derived(
    data.projects.length === 0
      ? undefined
      : data.projects.length === 1
        ? '1 project'
        : `${data.projects.length} projects`,
  );

  function openCreateProject(): void {
    if (!projectBlocked) {
      createProjectDialogOpen = true;
      return;
    }
    if (projectGate.projectActionHref) void goto(projectGate.projectActionHref);
  }

  function handleProjectCreated(project: Project): void {
    void setActiveProject(project.id);
  }
</script>

{#snippet emptyActions()}
  <Button onclick={openCreateProject}>
    <Plus class="size-4" />
    {emptyActionLabel}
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
        {newProjectLabel}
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
            <span
              class={cn(
                'flex size-8 shrink-0 items-center justify-center rounded-md',
                identityTileClass(project.id),
              )}
            >
              <GalleryVerticalEnd class="size-4" />
            </span>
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

<CreateProjectDialog
  bind:open={createProjectDialogOpen}
  onProjectCreated={handleProjectCreated}
/>
