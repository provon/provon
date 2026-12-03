<script lang="ts">
  import WorkspaceProjectSwitcher from './WorkspaceProjectSwitcher.svelte';
  import type { Organization, Project } from '$lib/workspace/state';

  let {
    projects,
    activeProject,
    activeOrganization,
    isHostWorkspace,
    onProjectSelect,
  }: {
    projects: Project[];
    activeProject: Project | undefined;
    activeOrganization: Organization | undefined;
    isHostWorkspace: boolean;
    onProjectSelect: (projectId: string) => void;
  } = $props();
</script>

{#if !isHostWorkspace}
  <WorkspaceProjectSwitcher
    {projects}
    {activeProject}
    {activeOrganization}
    {isHostWorkspace}
    {onProjectSelect}
  />
{/if}
