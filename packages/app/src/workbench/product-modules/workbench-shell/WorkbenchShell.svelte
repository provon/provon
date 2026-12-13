<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/stores';
  import type { GuardrailProfile } from '@provon/guardrails/profile';
  import AppShell from './components/AppShell.svelte';
  import type {
    BreadcrumbSection,
    NavItem,
  } from './navigation-types';
  import { hydrateNavigationLayout } from './navigation-layout';
  import ProjectQuickstart from './components/ProjectQuickstart.svelte';
  import TopbarProjectSwitcher from './components/workspace/TopbarProjectSwitcher.svelte';
  import SidebarWorkspaceSwitcher from './components/SidebarWorkspaceSwitcher.svelte';
  import {
    projectRouteOrFallback,
    workspaceProjectRoutes,
    type ProjectRoutePath,
  } from '$lib/workspace/project-routes';
  import { workspaceOrganizationRoutes } from '$lib/workspace/organization-routes';
  import { createWorkspaceNavigation } from './navigation';
  import { workspaceRouteScope } from './navigation-route';
  import { buildNavigationExtension } from '$workbench/navigation-extension';
  import SettingsOverlay from '../settings/components/SettingsOverlay.svelte';
  import { accountSettingsHref } from '../settings/settings-route';
  import { openSettings } from '../settings/settings-url';
  import type { WorkbenchPageData } from '$lib/workspace/route-context';
  import { workbenchHostCapabilities } from '$workbench/host';
  import {
    activeOrgProjects,
    activeOrganization,
    activeProject,
    appMeta,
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
    initialGuardrailProfile?: GuardrailProfile | null;
    guardrailLoadError?: string | null;
  }

  interface ShellData extends WorkbenchPageData {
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

  onMount(() => {
    hydrateNavigationLayout();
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

  /** Neutral path builder passed to navigation extensions (no commercial fields). */
  function organizationPath(pathname: string): string {
    return $activeOrganization?.slug
      ? `/organizations/${encodeURIComponent($activeOrganization.slug)}${pathname}`
      : '#';
  }

  /** Settings-scoped path builder for host-contributed in-overlay sections. */
  function organizationSettingsPath(pathname: string): string {
    return $activeOrganization?.slug
      ? `/settings/organizations/${encodeURIComponent($activeOrganization.slug)}${pathname}`
      : '#';
  }

  const routeScope = $derived(workspaceRouteScope($page.url.pathname));

  const profileContext = $derived({
    projectHref,
    modelsSettingsHref: () =>
      $activeProject?.slug ? workspaceProjectRoutes.models($activeProject.slug) : '#',
  });
  const workspaceNavigation = $derived(createWorkspaceNavigation(profileContext));
  const navigation = $derived(workspaceNavigation.navigation satisfies NavItem[]);
  const navigationExtension = $derived(
    buildNavigationExtension({
      organizationRole: $activeOrganization?.role ?? null,
      organizationPath,
      organizationSettingsPath,
    }),
  );
  const breadcrumbSections = $derived(
    ([] as BreadcrumbSection[]).concat(
      workspaceNavigation.breadcrumbSections,
      navigationExtension.breadcrumbItems,
    ),
  );
  // The account menu carries account-level entries only; host settingsItems are
  // settings-overlay navigation and must not surface as account-menu actions.
  const settingsMenuGroups = $derived(workspaceNavigation.settingsMenuGroups);
</script>

<AppShell
  {navigation}
  {breadcrumbSections}
  {settingsMenuGroups}
  {appMeta}
  isHostWorkspace={$isHostWorkspace}
  authActionsEnabled={workbenchHostCapabilities.authentication}
  accountMenuExtension={accountMenuExtension}
  shellOverlayExtension={shellOverlayExtension}
>
  {#snippet launcherSwitcher()}
    {#if routeScope === 'account'}
      <a href="/" class="px-2 text-body font-semibold text-foreground no-underline">Provon</a>
    {:else}
    <div class="flex min-w-0 items-center gap-1">
      <SidebarWorkspaceSwitcher
        projects={$activeOrgProjects}
        activeProject={$activeProject}
        isHostWorkspace={$isHostWorkspace}
        organizations={$organizations}
        activeOrganization={$activeOrganization}
        onOrganizationSelect={handleOrganizationSelect}
        onProjectSelect={handleProjectSelect}
      />
      {#if !$isHostWorkspace && routeScope === 'project'}
        <span class="text-muted-foreground">/</span>
        <TopbarProjectSwitcher
          projects={$activeOrgProjects}
          activeProject={$activeProject}
          activeOrganization={$activeOrganization}
          isHostWorkspace={$isHostWorkspace}
          onProjectSelect={handleProjectSelect}
        />
      {/if}
    </div>
    {/if}
  {/snippet}

  {#snippet sidebarHeaderSwitcher()}
    <SidebarWorkspaceSwitcher
      variant="sidebar"
      projects={$activeOrgProjects}
      activeProject={$activeProject}
      isHostWorkspace={$isHostWorkspace}
      organizations={$organizations}
      activeOrganization={$activeOrganization}
      onOrganizationSelect={handleOrganizationSelect}
      onProjectSelect={handleProjectSelect}
    />
  {/snippet}

  {#snippet sidebarProjectSwitcher()}
    {#if routeScope === 'project'}
    <TopbarProjectSwitcher
      projects={$activeOrgProjects}
      activeProject={$activeProject}
      activeOrganization={$activeOrganization}
      isHostWorkspace={$isHostWorkspace}
      onProjectSelect={handleProjectSelect}
    />
    {/if}
  {/snippet}

  {#snippet topbarActions()}
    {#if routeScope === 'project' && data?.projectQuickstart}
      {#key data.projectQuickstart.projectId}
        <ProjectQuickstart
          projectId={data.projectQuickstart.projectId}
          projectActivatedAt={data.projectQuickstart.activatedAt}
          apiBaseUrl={data.projectQuickstart.apiBaseUrl}
          maskedApiKey={data.projectQuickstart.maskedApiKey}
          initialProfile={data.projectQuickstart.initialGuardrailProfile ?? null}
          initialLoadError={data.projectQuickstart.guardrailLoadError ?? null}
        />
      {/key}
    {/if}
  {/snippet}

  {@render children?.()}
</AppShell>

<SettingsOverlay workspace={data?.workspace ?? null} />
