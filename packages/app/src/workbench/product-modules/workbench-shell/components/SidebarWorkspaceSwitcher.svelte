<script lang="ts">
  import WorkspaceProjectSwitcher from './workspace/WorkspaceProjectSwitcher.svelte';
  import WorkspaceTeamSwitcher from './workspace/WorkspaceTeamSwitcher.svelte';
  import type { Organization, Project } from '$lib/workspace/state';

  let {
    variant = 'topbar',
    projects,
    activeProject,
    isHostWorkspace,
    organizations,
    activeOrganization,
    onProjectSelect,
    onOrganizationSelect,
  }: {
    /** `sidebar` renders the full-width trigger used in the sidebar header. */
    variant?: 'topbar' | 'sidebar';
    projects: Project[];
    activeProject: Project | undefined;
    isHostWorkspace: boolean;
    organizations: Organization[];
    activeOrganization: Organization | undefined;
    onProjectSelect: (projectId: string) => void;
    onOrganizationSelect: (organizationId: string) => void;
  } = $props();
</script>

{#if isHostWorkspace}
  <WorkspaceProjectSwitcher
    {projects}
    {activeProject}
    {activeOrganization}
    {isHostWorkspace}
    {onProjectSelect}
    variant="sidebar"
  />
{:else}
  <WorkspaceTeamSwitcher
    {organizations}
    {activeOrganization}
    {onOrganizationSelect}
    {onProjectSelect}
    {variant}
  />
{/if}
