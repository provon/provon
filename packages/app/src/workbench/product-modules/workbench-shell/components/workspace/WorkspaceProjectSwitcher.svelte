<script lang="ts">
  import type { Organization, Project } from '$lib/workspace/state';
  import { goto } from '$app/navigation';
  import { page } from '$app/stores';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import { Kbd } from '$lib/components/ui/kbd/index.js';
  import * as Empty from '$lib/components/ui/empty/index.js';
  import ChevronsUpDown from '@lucide/svelte/icons/chevrons-up-down';
  import Plus from '@lucide/svelte/icons/plus';
  import GalleryVerticalEnd from '@lucide/svelte/icons/gallery-vertical-end';
  import Search from '@lucide/svelte/icons/search';
  import Settings from '@lucide/svelte/icons/settings';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import { Input } from '$lib/components/ui/input/index.js';
  import { projectSettingsHref } from '../../../settings/settings-route';
  import { openSettings } from '../../../settings/settings-url';
  import { capacityGate } from '$lib/workspace/capacity-gate';
  import { cn, identityTileClass } from '$lib/utils';
  import CreateProjectDialog from './CreateProjectDialog.svelte';

  let {
    projects,
    activeProject,
    activeOrganization,
    isHostWorkspace,
    onProjectSelect,
    variant = 'topbar',
  }: {
    projects: Project[];
    activeProject: Project | undefined;
    activeOrganization: Organization | undefined;
    isHostWorkspace: boolean;
    onProjectSelect: (projectId: string) => void;
    variant?: 'topbar' | 'sidebar';
  } = $props();

  let createProjectDialogOpen = $state(false);
  let projectMenuOpen = $state(false);
  let projectQuery = $state('');
  let createProjectIntentConsumed = $state(false);

  const activeProjectLabel = $derived(activeProject?.name || 'All Projects');
  const triggerClass = $derived(
    variant === 'sidebar'
      ? 'h-9 w-full justify-start gap-2.5 rounded-md border-0 px-3 text-body font-medium text-sidebar-foreground shadow-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground'
      : 'h-9 max-w-56 gap-2 rounded-md px-2.5 text-body font-medium text-sidebar-foreground/80 shadow-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground',
  );
  const contentClass = $derived(
    variant === 'sidebar'
      ? 'w-[--bits-dropdown-menu-anchor-width] min-w-56 overflow-hidden'
      : 'w-64 overflow-hidden',
  );
  const labelClass = $derived(
    variant === 'sidebar'
      ? 'min-w-0 flex-1 truncate text-left leading-none'
      : 'min-w-0 truncate text-left leading-none',
  );
  const chevronClass = $derived(
    variant === 'sidebar'
      ? 'ml-auto size-3.5 shrink-0 text-muted-foreground'
      : 'size-4 shrink-0 text-muted-foreground',
  );
  const projectGate = $derived($capacityGate);
  const projectBlocked = $derived(!projectGate.canCreateProject);
  const createProjectLabel = $derived(
    projectBlocked ? 'Upgrade to add a project' : 'Create project',
  );
  const createProjectDescription = $derived(
    projectGate.projectMessage
      ?? projectGate.projectLimit != null
        ? `${projectGate.projectCount ?? 0} of ${projectGate.projectLimit} projects`
        : activeOrganization
          ? `Add to ${activeOrganization.name}`
          : 'Select an organization',
  );
  const filteredProjects = $derived.by(() => {
    const query = projectQuery.trim().toLowerCase();
    if (!query) return projects;
    return projects.filter((project) => {
      const searchableText = `${project.name} ${project.description}`.toLowerCase();
      return searchableText.includes(query);
    });
  });

  $effect(() => {
    if (!projectMenuOpen) projectQuery = '';
  });

  $effect(() => {
    if (
      createProjectIntentConsumed ||
      projectBlocked ||
      $page.url.searchParams.get('createProject') !== '1'
    ) {
      return;
    }

    createProjectIntentConsumed = true;
    createProjectDialogOpen = true;
    const next = new URL($page.url);
    next.searchParams.delete('createProject');
    void goto(`${next.pathname}${next.search}${next.hash}`, {
      replaceState: true,
      noScroll: true,
      keepFocus: true,
    });
  });

  function chooseProject(projectId: string): void {
    onProjectSelect(projectId);
    projectMenuOpen = false;
  }

  function openProjectSettings(projectId: string): void {
    projectMenuOpen = false;
    const project = projects.find((candidate) => candidate.id === projectId);
    openSettings(projectSettingsHref(project?.slug ?? projectId, 'general'));
  }

  function closeProjectMenuOnEscape(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    projectMenuOpen = false;
  }

  function handleCreateProjectIntent(): void {
    projectMenuOpen = false;
    createProjectDialogOpen = true;
  }

  function openProjectUpgrade(): void {
    projectMenuOpen = false;
    if (!projectGate.projectActionHref) return;
    void goto(projectGate.projectActionHref);
  }
</script>

<DropdownMenu.Root bind:open={projectMenuOpen}>
  <DropdownMenu.Trigger>
    {#snippet child({ props: triggerProps })}
      <Button
        {...triggerProps}
        variant="ghost"
        class={triggerClass}
      >
        <span
          class={cn(
            'flex size-6 shrink-0 items-center justify-center rounded-full',
            identityTileClass(activeProject?.id ?? activeProjectLabel),
          )}
        >
          <GalleryVerticalEnd class="size-3" />
        </span>
        <span class={labelClass}>{activeProjectLabel}</span>
        <ChevronsUpDown class={chevronClass} />
      </Button>
    {/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content
    class={contentClass}
    align="start"
    side="bottom"
    sideOffset={8}
  >
    <div class="p-2">
      <div class="relative">
        <Search class="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          bind:value={projectQuery}
          type="search"
          placeholder="Find Project..."
          class="h-9 rounded-full bg-muted/60 pl-9 pr-12 text-body shadow-none focus-visible:bg-card"
          aria-label="Find project"
          onkeydown={closeProjectMenuOnEscape}
        />
        <Kbd class="absolute right-2 top-1/2 -translate-y-1/2 rounded-full border-border bg-card px-1.5 text-micro text-muted-foreground shadow-none">
          Esc
        </Kbd>
      </div>
    </div>

    {#if filteredProjects.length > 0}
      <div class="max-h-72 overflow-y-auto px-1">
        {#each filteredProjects as project (project.id)}
          <DropdownMenu.Item
            onclick={() => chooseProject(project.id)}
            class={`min-h-8 cursor-pointer gap-3 rounded-md p-2 group ${project.id === activeProject?.id ? 'bg-sidebar-accent' : ''}`}
          >
            <span
              class={cn(
                'flex size-5 shrink-0 items-center justify-center rounded-md',
                identityTileClass(project.id),
              )}
            >
              <GalleryVerticalEnd class="size-3" />
            </span>
            <span
              class="min-w-0 flex-1 truncate text-body leading-none"
              class:font-semibold={project.id === activeProject?.id}
              class:font-medium={project.id !== activeProject?.id}
            >
              {project.name}
            </span>
            <button
              type="button"
              onclick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                openProjectSettings(project.id);
              }}
              class="ml-auto flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-[opacity,background-color,color] hover:bg-background hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none group-hover:opacity-100 group-data-[highlighted]:opacity-100"
              aria-label={`Open ${project.name} settings`}
              title="Project settings"
            >
              <Settings class="size-3.5" />
            </button>
          </DropdownMenu.Item>
        {/each}
      </div>
    {:else}
      <Empty.Root class="mx-1 my-1 min-h-24 gap-2 border-0 p-4 text-muted-foreground">
        <Empty.Media>
          <TriangleAlert class="size-4" />
        </Empty.Media>
        <Empty.Description>No projects found</Empty.Description>
      </Empty.Root>
    {/if}

    <DropdownMenu.Separator />

    <DropdownMenu.Item
      class="min-h-8 cursor-pointer gap-3 rounded-md p-2"
      onclick={projectBlocked ? openProjectUpgrade : handleCreateProjectIntent}
    >
      <span class="flex size-5 shrink-0 items-center justify-center rounded-md border border-dashed border-border/80 bg-background transition-colors **:text-muted-foreground!">
        <Plus class="size-3.5" />
      </span>
      <span class="min-w-0 flex-1 leading-none">
        <span class="block truncate text-body font-medium text-muted-foreground">
          {createProjectLabel}
        </span>
        <span class="mt-1 block truncate text-micro text-muted-foreground">
          {createProjectDescription}
        </span>
      </span>
    </DropdownMenu.Item>
  </DropdownMenu.Content>
</DropdownMenu.Root>

<CreateProjectDialog bind:open={createProjectDialogOpen} onProjectCreated={(project) => chooseProject(project.id)} />
