<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import { beforeNavigate, goto } from '$app/navigation';
  import { page } from '$app/stores';
  import MessageSquarePlus from '@lucide/svelte/icons/message-square-plus';
  import AppShell from './components/AppShell.svelte';
  import type { NavItem } from './navigation-types';
  import WorkspaceProjectSwitcher from './components/workspace/WorkspaceProjectSwitcher.svelte';
  import AccountOrganizationSwitcher from './components/workspace/AccountOrganizationSwitcher.svelte';
  import CreateOrganizationFlowDialog from './components/workspace/CreateOrganizationFlowDialog.svelte';
  import ProjectQuickstart from './components/ProjectQuickstart.svelte';
  import {
    projectRouteOrFallback,
    workspaceProjectRoutes,
    type ProjectRoutePath,
  } from '$lib/workspace/project-routes';
  import { workspaceOrganizationRoutes } from '$lib/workspace/organization-routes';
  import { createWorkspaceNavigation } from './navigation';
  import { workspaceRouteScope } from './navigation-route';
  import SettingsOverlay from '../settings/components/SettingsOverlay.svelte';
  import InboxMenu from '../inbox/components/InboxMenu.svelte';
  import SidebarTaskList from '../tasks/components/SidebarTaskList.svelte';
  import TraceExplorerDrawer from '../observability/components/TraceExplorerDrawer.svelte';
  import type { AgentTaskView } from '@provon/tasks/tasks';
  import { accountSettingsHref } from '../settings/settings-route';
  import {
    currentSettingsHref,
    isSettingsPathname,
    navigateSettings,
    openSettings,
  } from '../settings/settings-url';
  import type { WorkbenchPageData } from '$lib/workspace/route-context';
  import { workbenchHostCapabilities } from '$workbench/host';
  import {
    activeOrgProjects,
    activeOrganization,
    activeProject,
    bootstrapStoredSelection,
    isHostWorkspace,
    organizations,
    resolveOrganizationSelection,
    resolveProjectSelection,
    setActiveOrganizationContext,
    setActiveProject,
    setWorkspace,
  } from '$lib/workspace/state';

  interface ShellQuickstart {
    projectId: string;
    activatedAt: number | null;
    apiBaseUrl: string;
    maskedApiKey?: string;
  }

  interface ShellData extends WorkbenchPageData {
    projectId?: string;
    projectSlug?: string;
    project?: { name: string };
    tasks?: AgentTaskView[];
    tasksNextCursor?: string | null;
    tasksError?: string | null;
    projectQuickstart?: ShellQuickstart;
    gatewayStatus?: unknown;
  }

  let {
    data,
    children,
    accountMenuExtension,
    shellOverlayExtension,
  } = $props<{
    data?: ShellData;
    children?: Snippet;
    /** Neutral extension seam: extra account-menu entries supplied by a host shell. */
    accountMenuExtension?: Snippet;
    /** Neutral extension seam: root-level overlays supplied by a host shell. */
    shellOverlayExtension?: Snippet;
  }>();

  let createOrganizationDialogOpen = $state(false);

  // Settings links anywhere in the product open the overlay over the current page.
  // Without this, a plain link or goto replaces the page, so closing Settings
  // drops the user on a fallback route instead of returning to what they were doing.
  beforeNavigate((navigation) => {
    if (navigation.type !== 'goto' && navigation.type !== 'link') return;
    if (typeof window === 'undefined') return;
    const to = navigation.to?.url;
    if (!to || !isSettingsPathname(to.pathname)) return;
    const href = `${to.pathname}${to.search}${to.hash}`;
    if (currentSettingsHref() === href) return;
    navigation.cancel();
    if (isSettingsPathname(window.location.pathname)) navigateSettings(href);
    else openSettings(href);
  });

  onMount(() => {
    bootstrapStoredSelection();
    syncActiveOrganizationFromRoute();
  });

  onMount(() => {
    const handleKeydown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key !== ',') return;
      if (!workbenchHostCapabilities.accountSettings) return;
      event.preventDefault();
      openSettings(accountSettingsHref());
    };
    window.addEventListener('keydown', handleKeydown);
    return () => window.removeEventListener('keydown', handleKeydown);
  });

  $effect(() => {
    if (data?.workspace) {
      setWorkspace(data.workspace.organizations, data.workspace.projects);
    }
  });

  $effect(() => {
    const routeProjectId = $page.params.projectId;
    const activeProjectId = $activeProject?.id ?? '';
    if (!routeProjectId) return;

    const selection = resolveProjectSelection(routeProjectId);
    const selectedProject = data?.workspace?.projects.find(
      (project: { id: string; slug: string }) => project.id === selection.projectId,
    );
    if (
      selection.projectId &&
      selectedProject &&
      routeProjectId !== selectedProject.slug
    ) {
      void setActiveProject(selection.projectId);
    } else if (selection.projectId && selection.projectId !== activeProjectId) {
      void setActiveProject(selection.projectId);
    }
  });

  $effect(() => {
    syncActiveOrganizationFromRoute();
  });

  function handleOrganizationSelect(orgId: string): void {
    const selection = resolveOrganizationSelection(orgId);
    const organization = $organizations.find(
      (candidate) => candidate.id === selection.organizationId,
    );
    if (!organization) return;

    if (selection.projectId) {
      if (routeScope === 'organization') {
        setActiveOrganizationContext(selection.organizationId);
        void goto(organizationRouteHref(organization.slug));
      } else {
        void setActiveProject(selection.projectId);
      }
      return;
    }

    // Organizations without projects have no project route to preserve. Their
    // home is the only scope-stable landing, so switching never dead-ends.
    setActiveOrganizationContext(selection.organizationId);
    if (routeScope === 'organization') {
      void goto(organizationRouteHref(organization.slug));
    } else {
      void goto(workspaceOrganizationRoutes.home(organization.slug));
    }
  }

  /** Swap the organization segment while preserving the org-scoped subpage. */
  function organizationRouteHref(slug: string): string {
    const segments = $page.url.pathname.split('/');
    segments[2] = encodeURIComponent(slug);
    return `${segments.join('/')}${$page.url.search}${$page.url.hash}`;
  }

  function syncActiveOrganizationFromRoute(): void {
    const routeOrganizationId = $page.params.organizationId;
    if (!routeOrganizationId) return;
    const selection = resolveOrganizationSelection(routeOrganizationId);
    const organization = data?.workspace?.organizations.find(
      (candidate: { id: string; slug: string }) => candidate.id === selection.organizationId,
    );
    if (!organization) return;
    setActiveOrganizationContext(selection.organizationId);
    if (routeOrganizationId !== organization.slug) {
      const next = new URL($page.url);
      const segments = next.pathname.split('/');
      if (segments[1] === 'organizations' && segments[2]) {
        segments[2] = encodeURIComponent(organization.slug);
        next.pathname = segments.join('/');
        void goto(`${next.pathname}${next.search}${next.hash}`, {
          replaceState: true,
          noScroll: true,
          keepFocus: true,
        });
      }
    }
  }

  function handleProjectSelect(projectId: string): void {
    const selection = resolveProjectSelection(projectId);
    if (selection.projectId) void setActiveProject(selection.projectId);
  }

  function projectHref(pathname: ProjectRoutePath): string {
    return projectRouteOrFallback($activeProject?.slug, pathname);
  }

  const routeScope = $derived(workspaceRouteScope($page.url.pathname));
  const inboxUserId = $derived($page.data.session?.user?.id ?? '');
  const sidebarPrimaryAction = $derived(
    routeScope === 'project' && $activeProject
      ? { href: workspaceProjectRoutes.home($activeProject.slug), label: 'New task', icon: MessageSquarePlus }
      : undefined,
  );

  const workspaceNavigation = $derived(createWorkspaceNavigation({ projectHref }));
  const navigation = $derived(workspaceNavigation.navigation satisfies NavItem[]);
  const settingsMenuGroups = $derived(workspaceNavigation.settingsMenuGroups);
</script>

<AppShell
  {navigation}
  {sidebarPrimaryAction}
  {settingsMenuGroups}
  authActionsEnabled={workbenchHostCapabilities.authentication}
  {accountMenuExtension}
  {shellOverlayExtension}
>
  {#snippet sidebarHeaderSwitcher()}
    <WorkspaceProjectSwitcher
      projects={$activeOrgProjects}
      activeProject={$activeProject}
      activeOrganization={$activeOrganization}
      onProjectSelect={handleProjectSelect}
    />
  {/snippet}

  {#snippet sidebarSetupCard()}
    {#if routeScope === 'project' && data?.projectQuickstart}
      {#key data.projectQuickstart.projectId}
        <ProjectQuickstart
          projectId={data.projectQuickstart.projectId}
          projectActivatedAt={data.projectQuickstart.activatedAt}
          apiBaseUrl={data.projectQuickstart.apiBaseUrl}
          maskedApiKey={data.projectQuickstart.maskedApiKey}
          userId={inboxUserId}
        />
      {/key}
    {/if}
  {/snippet}

  {#snippet taskList()}
    {#if routeScope === 'project' && data?.projectSlug}
      <SidebarTaskList
        projectId={data.projectId ?? $activeProject?.id ?? ''}
        projectSlug={data.projectSlug}
        projectName={data.project?.name ?? data.projectSlug}
        runners={$page.data.runners ?? []}
        tasks={data.tasks ?? []}
        nextCursor={data.tasksNextCursor ?? null}
        error={data.tasksError ?? null}
        activeTaskId={$page.params.taskId ?? null}
      />
    {/if}
  {/snippet}

  {#snippet sidebarFooterActions()}
    {#if routeScope === 'project' && $activeProject && inboxUserId}
      <InboxMenu
        projectId={$activeProject.id}
        projectSlug={$activeProject.slug}
        userId={inboxUserId}
      />
    {/if}
  {/snippet}

  {#snippet accountOrganizationSwitcher()}
    {#if !$isHostWorkspace}
      <AccountOrganizationSwitcher
        organizations={$organizations}
        activeOrganization={$activeOrganization}
        onOrganizationSelect={handleOrganizationSelect}
        onCreateOrganization={() => (createOrganizationDialogOpen = true)}
      />
    {/if}
  {/snippet}

  {@render children?.()}
</AppShell>

<CreateOrganizationFlowDialog bind:open={createOrganizationDialogOpen} />

<SettingsOverlay workspace={data?.workspace ?? null} />
<TraceExplorerDrawer projectId={$activeProject?.id ?? null} />
