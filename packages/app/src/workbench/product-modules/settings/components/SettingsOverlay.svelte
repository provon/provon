<script lang="ts">
  import { browser } from '$app/environment';
  import { goto, refreshAll } from '$app/navigation';
  import { ArrowUpRight, X } from '@lucide/svelte';
  import { toast } from 'svelte-sonner';
  import type {
    UpdatedOrganization,
    UpdatedProject,
    WorkspaceOrganization,
    WorkspaceProject,
    WorkspaceSummary,
  } from '@provon/api/workbench/api-types';
  import { workbenchHostCapabilities } from '$workbench/host';
  import { buildNavigationExtension } from '$workbench/navigation-extension';
  import { settingsExtensionSections } from '$workbench/settings-extension';
  import { Button } from '$lib/components/ui/button';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';
  import * as AlertDialog from '$lib/components/ui/alert-dialog';
  import * as Dialog from '$lib/components/ui/dialog';
  import * as Select from '$lib/components/ui/select';
  import SearchInput from '$lib/components/ui/search-input/SearchInput.svelte';
  import { Skeleton } from '$lib/components/ui/skeleton';
  import Icon from '$lib/components/ui/icon/Icon.svelte';
  import {
    activeOrganization,
    activeProject,
    isHostWorkspace,
    setActiveOrganizationContext,
    setActiveProjectContext,
  } from '$lib/workspace/state';
  import { cn } from '$lib/utils';
  import { AgentSettingsInventory } from '../agent-settings-inventory.svelte';
  import {
    organizationExtensionSettingsHref,
    organizationSettingsHref,
    parseSettingsPath,
    projectSettingsHref,
    settingsRouteKey,
    type OrganizationSettingsSection,
  } from '../settings-route';
  import {
    findWorkspaceOrganization,
    findWorkspaceProject,
  } from '../settings-data.svelte';
  import { SettingsDirtyTracker } from '../settings-dirty.svelte';
  import {
    SettingsDataStore,
    accountSettingsScopeKey,
    organizationSettingsScopeKey,
    projectSettingsScopeKey,
  } from '../settings-store.svelte';
  import {
    buildSettingsNavigation,
    filterSettingsNavigation,
    settingsNavigationLabel,
    type SettingsNavItem,
  } from '../settings-navigation';
  import {
    closeSettings,
    currentSettingsHref,
    currentSettingsPathname,
    currentSettingsSearchParams,
    navigateSettings,
    settingsHistoryHref,
  } from '../settings-url';
  import AccountProfileSection from './AccountProfileSection.svelte';
  import AccountSecuritySection from './AccountSecuritySection.svelte';
  import OrganizationGeneralSection from './OrganizationGeneralSection.svelte';
  import OrganizationAgentProvidersSection from './OrganizationAgentProvidersSection.svelte';
  import OrganizationAgentDevicesSection from './OrganizationAgentDevicesSection.svelte';
  import OrganizationApiKeysSection from './OrganizationApiKeysSection.svelte';
  import OrganizationMemoriesSection from './OrganizationMemoriesSection.svelte';
  import OrganizationMembersSection from './OrganizationMembersSection.svelte';
  import OrganizationModelsSection from './OrganizationModelsSection.svelte';
  import OrganizationRulesSection from './OrganizationRulesSection.svelte';
  import ProjectAccessSection from './ProjectAccessSection.svelte';
  import ProjectDangerSection from './ProjectDangerSection.svelte';
  import ProjectGeneralSection from './ProjectGeneralSection.svelte';
  import ProjectMcpSection from './ProjectMcpSection.svelte';

  let { workspace }: { workspace: WorkspaceSummary | null } = $props();

  const dirtyTracker = new SettingsDirtyTracker();
  const settingsStore = new SettingsDataStore();
  const historyHref = $derived(settingsHistoryHref());
  const settingsPathname = $derived.by(() => {
    const stateHref = historyHref;
    if (stateHref) return new URL(stateHref, 'http://settings.local').pathname;
    return currentSettingsPathname();
  });
  const extensionSectionIds = settingsExtensionSections.map((section) => section.id);
  const route = $derived(
    settingsPathname ? parseSettingsPath(settingsPathname, extensionSectionIds) : null,
  );
  const extensionSection = $derived(
    route?.scope === 'organization' && 'extension' in route && route.extension
      ? (settingsExtensionSections.find((section) => section.id === route.section) ?? null)
      : null,
  );
  const routeKey = $derived(route ? settingsRouteKey(route) : '');
  const agentProviderId = $derived(
    (historyHref
      ? new URL(historyHref, 'http://settings.local').searchParams
      : currentSettingsSearchParams()
    ).get('provider'),
  );
  const connectedProvider = $derived(
    settingsPathname ? currentSettingsSearchParams().get('connectedProvider') : null,
  );

  let pendingGuardAction: (() => void) | null = null;
  let discardDialogOpen = $state(false);

  const scopeOrganization = $derived.by((): WorkspaceOrganization | null => {
    if (route?.scope === 'organization') {
      return findWorkspaceOrganization(workspace, route.organizationId);
    }
    return $activeOrganization
      ? {
          id: $activeOrganization.id,
          slug: $activeOrganization.slug,
          name: $activeOrganization.name,
          role: $activeOrganization.role ?? 'VIEWER',
          kind: $activeOrganization.kind,
        }
      : null;
  });

  const scopeProject = $derived.by((): WorkspaceProject | null => {
    if (route?.scope === 'project') {
      return findWorkspaceProject(workspace, route.projectId);
    }
    return $activeProject
      ? {
          id: $activeProject.id,
          slug: $activeProject.slug,
          organizationId: $activeProject.organizationId,
          name: $activeProject.name,
          description: $activeProject.description,
          activatedAt: $activeProject.activatedAt,
          role: $activeProject.role ?? 'VIEWER',
        }
      : null;
  });

  const activeScopeKey = $derived.by((): string | null => {
    if (!route) return null;
    if (route.scope === 'account') return accountSettingsScopeKey();
    if (route.scope === 'organization' && scopeOrganization) {
      return organizationSettingsScopeKey(scopeOrganization.id);
    }
    if (route.scope === 'project' && scopeProject) {
      return projectSettingsScopeKey(scopeProject.id);
    }
    return null;
  });

  const activeEntry = $derived(settingsStore.entry(activeScopeKey));
  const agentSection = $derived(
    route?.scope === 'organization' &&
      (route.section === 'providers' || route.section === 'devices')
      ? route.section
      : null,
  );
  const agentInventories = new Map<string, AgentSettingsInventory>();
  const agentInventory = $derived.by(() => {
    const id = scopeOrganization?.id;
    if (!agentSection || !id) return null;
    let inventory = agentInventories.get(id);
    if (!inventory) {
      inventory = new AgentSettingsInventory(id);
      agentInventories.set(id, inventory);
    }
    return inventory;
  });

  $effect(() => {
    const inventory = agentInventory;
    if (inventory) return inventory.watch();
  });
  const activeData = $derived(activeEntry?.status === 'ready' ? activeEntry.data : null);
  const projectSettingsEntry = $derived(
    scopeProject ? settingsStore.entry(projectSettingsScopeKey(scopeProject.id)) : null,
  );
  const projectSettings = $derived(
    projectSettingsEntry?.status === 'ready' &&
      projectSettingsEntry.data.scope === 'project'
      ? projectSettingsEntry.data.project
      : null,
  );
  const canDeleteProject = $derived(
    projectSettings?.capabilities.canDeleteProject ??
      (scopeProject?.role === 'OWNER' || scopeProject?.role === 'ADMIN'),
  );

  const visibleOrganization = $derived(
    workbenchHostCapabilities.organizationSettings && !$isHostWorkspace
      ? scopeOrganization
      : null,
  );

  const navigationExtension = $derived(
    buildNavigationExtension({
      organizationRole: visibleOrganization?.role ?? null,
      organizationPath: (path: string) =>
        visibleOrganization
          ? `/organizations/${encodeURIComponent(visibleOrganization.slug)}${path}`
          : '#',
      organizationSettingsPath: (path: string) =>
        visibleOrganization
          ? `/settings/organizations/${encodeURIComponent(visibleOrganization.slug)}${path}`
          : '#',
    }),
  );

  const navGroups = $derived(
    buildSettingsNavigation({
      accountSettingsEnabled: workbenchHostCapabilities.accountSettings,
      organization: visibleOrganization,
      project: scopeProject,
      canDeleteProject,
      mcpEnabled: workbenchHostCapabilities.mcp,
      extensionItems: navigationExtension.settingsItems,
    }),
  );

  let searchQuery = $state('');
  // The frame stays a single fixed size for every section. While the Playground drill is
  // open, or a full-height console section (API keys, Memories) is active, the content pane
  // switches to a fixed-height flex chain so the console fills the pane and scrolls internally
  // instead of resizing it.
  let modelsPlayground = $state(false);
  const contentPaneFills = $derived(
    modelsPlayground ||
      (route?.scope === 'organization' &&
        (route.section === 'api-keys' || route.section === 'memories')),
  );

  const filteredNavGroups = $derived(filterSettingsNavigation(navGroups, searchQuery));
  const currentNavLabel = $derived(settingsNavigationLabel(navGroups, settingsPathname));
  const currentSectionLabel = $derived.by(() => {
    for (const group of navGroups) {
      const item = group.items.find((candidate) => candidate.href === settingsPathname);
      if (item) return item.label;
    }
    return 'Settings';
  });

  // The settings overlay is a second surface above a still-mounted page, so it
  // cannot rely on <svelte:head><title> (the page's title element stays first in
  // the document). Prepending the overlay title takes precedence while open and
  // removing it restores the underlying page title on close.
  $effect(() => {
    if (!browser || !route) return;
    const title = document.createElement('title');
    title.dataset.provonSettingsTitle = '';
    title.textContent = `${currentSectionLabel} · Settings · Provon`;
    document.head.prepend(title);
    return () => title.remove();
  });

  $effect(() => {
    if (!routeKey) return;
    dirtyTracker.reset();
  });

  // Leaving the Models section (or closing settings) must restore normal content scrolling.
  $effect(() => {
    routeKey;
    modelsPlayground = false;
  });

  $effect(() => {
    if (!route) return;
    if (route.scope === 'account') {
      void settingsStore.ensureAccount();
    } else if (route.scope === 'organization' && scopeOrganization && !extensionSection) {
      void settingsStore.ensureOrganization(scopeOrganization.id);
    } else if (route.scope === 'project' && scopeProject) {
      void settingsStore.ensureProject(scopeProject.id);
    }
  });

  $effect(() => {
    // Extension sections resolve the organization from the workspace summary;
    // they do not need the organization settings read just to set the context.
    if (extensionSection && scopeOrganization) {
      setActiveOrganizationContext(scopeOrganization.id);
      return;
    }
    const data = activeData;
    if (!data) return;
    if (data.scope === 'organization') {
      setActiveOrganizationContext(data.organization.id);
    } else if (data.scope === 'project') {
      setActiveProjectContext(data.project.id);
    }
  });

  async function reloadActiveScope(): Promise<void> {
    if (!route) return;
    if (route.scope === 'account') {
      await settingsStore.reloadAccount();
    } else if (route.scope === 'organization' && scopeOrganization) {
      await settingsStore.reloadOrganization(scopeOrganization.id);
    } else if (route.scope === 'project' && scopeProject) {
      await settingsStore.reloadProject(scopeProject.id);
    }
  }

  function isActive(item: SettingsNavItem): boolean {
    return settingsPathname === item.href;
  }

  function requestNavigate(item: SettingsNavItem): void {
    if (!item.fullPage && item.href === currentSettingsHref()) return;
    guardUnsaved(() => {
      if (item.fullPage) {
        void goto(item.href);
        return;
      }
      navigateSettings(item.href);
    });
  }

  function requestNavigateHref(href: string): void {
    if (href === currentSettingsHref()) return;
    guardUnsaved(() => navigateSettings(href));
  }

  function requestClose(): void {
    guardUnsaved(() => closeSettings(fallbackHref()));
  }

  function guardUnsaved(action: () => void): void {
    if (!dirtyTracker.dirty) {
      action();
      return;
    }
    pendingGuardAction = action;
    discardDialogOpen = true;
  }

  function discardAndContinue(): void {
    const action = pendingGuardAction;
    pendingGuardAction = null;
    discardDialogOpen = false;
    dirtyTracker.reset();
    action?.();
  }

  function setDiscardDialogOpen(next: boolean): void {
    discardDialogOpen = next;
    if (!next) pendingGuardAction = null;
  }

  // Nested section dialogs keep their own Escape handling; the overlay only
  // claims Escape when its discard guard is open or no other dialog is open.
  $effect(() => {
    if (!browser) return;
    const handleKeydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || route === null || event.defaultPrevented) return;
      if (discardDialogOpen) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setDiscardDialogOpen(false);
        return;
      }
      if (document.querySelector('[role="alertdialog"][data-state="open"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      requestClose();
    };
    window.addEventListener('keydown', handleKeydown, true);
    return () => window.removeEventListener('keydown', handleKeydown, true);
  });

  function fallbackHref(): string {
    if (route?.scope === 'project' && scopeProject) {
      return `/projects/${encodeURIComponent(scopeProject.slug)}/dashboard`;
    }
    if (route?.scope === 'organization' && scopeOrganization) {
      return `/organizations/${encodeURIComponent(scopeOrganization.slug)}`;
    }
    return '/';
  }

  async function handleAccountSaved(): Promise<void> {
    dirtyTracker.reset();
    await refreshAll();
    await reloadActiveScope();
  }

  async function handleOrganizationSaved(updated: UpdatedOrganization): Promise<void> {
    if (route?.scope !== 'organization') return;
    dirtyTracker.reset();
    await refreshAll();
    const nextHref =
      'extension' in route && route.extension
        ? organizationExtensionSettingsHref(updated.slug, route.section)
        : organizationSettingsHref(updated.slug, route.section as OrganizationSettingsSection);
    if (currentSettingsHref() !== nextHref) {
      navigateSettings(nextHref);
    }
    await reloadActiveScope();
  }

  async function handleProjectSaved(updated: UpdatedProject): Promise<void> {
    if (route?.scope !== 'project') return;
    dirtyTracker.reset();
    await refreshAll();
    const nextHref = projectSettingsHref(updated.slug, route.section);
    if (currentSettingsHref() !== nextHref) {
      navigateSettings(nextHref);
    }
    await reloadActiveScope();
  }

  async function handleSettingsChanged(): Promise<void> {
    await refreshAll();
    await reloadActiveScope();
  }

  function handleOpenOrganizationSettings(): void {
    if (route?.scope !== 'project') return;
    const organizationId = scopeProject?.organizationId;
    const organization = workspace?.organizations.find((item) => item.id === organizationId);
    if (!organization) {
      toast.error('Organization settings are unavailable');
      return;
    }
    requestNavigateHref(organizationSettingsHref(organization.slug, 'members'));
  }

  async function handleProjectDeleted(): Promise<void> {
    await goto('/');
  }

  function handleMobileSectionChange(value: string | undefined): void {
    if (!value) return;
    const item = navGroups
      .flatMap((group) => group.items)
      .find((candidate) => candidate.href === value);
    if (item) requestNavigate(item);
  }

  // Stable reference so the Models drill-in effect does not re-run on parent re-renders.
  function handlePlaygroundChange(active: boolean): void {
    modelsPlayground = active;
  }

  function playgroundProjectSlugFor(organizationId: string): string | null {
    if ($activeProject?.organizationId === organizationId) return $activeProject.slug;
    return (
      workspace?.projects.find((project) => project.organizationId === organizationId)?.slug ?? null
    );
  }
</script>

<Dialog.Root
  bind:open={() => route !== null, (next) => {
    if (!next) requestClose();
  }}
>
  <Dialog.Content
    showCloseButton={false}
    overlayClass="bg-foreground/20 supports-backdrop-filter:backdrop-blur-sm"
    class="z-(--z-modal) grid h-[min(760px,calc(100vh-32px))] w-[min(1120px,calc(100vw-32px))] max-w-none grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden rounded-xl border border-border/70 bg-card p-0 sm:max-w-none md:grid-cols-[248px_minmax(0,1fr)] md:grid-rows-1"
  >
    <Button
      variant="ghost"
      size="icon-sm"
      class="absolute right-3 top-3 z-50 rounded-full bg-card/80 shadow-sm backdrop-blur-sm hover:bg-muted"
      aria-label="Close settings"
      onclick={requestClose}
    >
      <X />
    </Button>

    <aside class="flex min-h-0 flex-col border-b border-border/60 bg-card md:border-b-0 md:border-r">
      <div class="flex h-12 shrink-0 items-center px-3">
        <Dialog.Title class="text-label font-medium text-foreground md:sr-only">Settings</Dialog.Title>
        <div class="hidden min-w-0 flex-1 md:block">
          <SearchInput
            bind:value={searchQuery}
            placeholder="Search settings"
            size="sm"
            aria-label="Search settings"
          />
        </div>
      </div>

      <div class="px-3 pb-3 md:hidden">
        <Select.Root
          type="single"
          value={settingsPathname ?? ''}
          onValueChange={handleMobileSectionChange}
        >
          <Select.Trigger class="w-full" aria-label="Settings section">
            {currentNavLabel}
          </Select.Trigger>
          <Select.Content>
            {#each navGroups as group (group.id)}
              {#each group.items as item (item.href)}
                <Select.Item value={item.href}>{group.label} · {item.label}</Select.Item>
              {/each}
            {/each}
          </Select.Content>
        </Select.Root>
      </div>

      <nav class="hidden min-h-0 flex-1 overflow-y-auto px-2 pb-3 md:block" aria-label="Settings">
        <div class="space-y-4">
          {#each filteredNavGroups as group (group.id)}
            <div>
              <p class="px-3 pb-1 text-caption font-medium text-muted-foreground">{group.label}</p>
              <div class="space-y-0.5">
                {#each group.items as item (item.href)}
                  <button
                    type="button"
                    class={cn(
                      'flex h-8 w-full items-center gap-2 rounded-md px-3 text-left text-label transition-colors',
                      isActive(item)
                        ? 'bg-muted text-foreground'
                        : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                      item.danger &&
                        !isActive(item) &&
                        'hover:bg-destructive/10 hover:text-destructive',
                      item.danger && isActive(item) && 'text-destructive',
                    )}
                    aria-current={isActive(item) ? 'page' : undefined}
                    onclick={() => requestNavigate(item)}
                  >
                    <Icon icon={item.icon} class="size-4 shrink-0" />
                    <span class="truncate">{item.label}</span>
                    {#if item.fullPage}
                      <ArrowUpRight
                        class="ml-auto size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    {/if}
                  </button>
                {/each}
              </div>
            </div>
          {/each}
          {#if filteredNavGroups.length === 0}
            <p class="px-3 py-2 text-label text-muted-foreground">No settings found.</p>
          {/if}
        </div>
      </nav>

      <Dialog.Description class="sr-only">
        Manage your personal account, organization, and project settings.
      </Dialog.Description>
    </aside>

    <div
      class={cn(
        'min-h-0',
        contentPaneFills ? 'flex min-h-0 flex-col overflow-hidden' : 'overflow-y-auto',
      )}
    >
      <div
        class={cn(
          // Extra right gutter clears the floating close button (top-right);
          // sticky section toolbars pin into this same content axis.
          'py-6 pl-5 pr-11 sm:py-8 sm:pl-8 sm:pr-11',
          contentPaneFills && 'flex min-h-0 flex-1 flex-col',
        )}
      >
        {#if extensionSection && visibleOrganization}
          {@const ExtensionSection = extensionSection.component}
          {#key routeKey}
            <ExtensionSection organization={visibleOrganization} />
          {/key}
        {:else if extensionSection}
          <div class="mx-auto w-full max-w-[720px] space-y-3" role="alert">
            <h2 class="text-title-lg font-medium tracking-tight-title text-foreground">
              Settings are unavailable
            </h2>
            <p class="text-body text-muted-foreground">
              This organization is not available for the selected settings section.
            </p>
          </div>
        {:else if !activeEntry || activeEntry.status === 'loading'}
          <div class="mx-auto w-full max-w-[720px] space-y-4">
            <Skeleton class="h-6 w-40" />
            <Skeleton class="h-4 w-64" />
            <Skeleton class="mt-6 h-44 w-full" />
          </div>
        {:else if activeEntry.status === 'error'}
          <div class="mx-auto w-full max-w-[720px] space-y-3" role="alert">
            <h2 class="text-title-lg font-medium tracking-tight-title text-foreground">
              Could not load settings
            </h2>
            <p class="text-body text-muted-foreground">{activeEntry.message}</p>
            <Button type="button" variant="outline" onclick={() => void reloadActiveScope()}>
              Try again
            </Button>
          </div>
        {:else if route}
          {@const data = activeEntry.data}
          {#key routeKey}
            {#if data.scope === 'account' && route.scope === 'account'}
              {#if route.section === 'profile'}
                <AccountProfileSection
                  account={data.account}
                  {dirtyTracker}
                  onSaved={handleAccountSaved}
                />
              {:else}
                <AccountSecuritySection
                  account={data.account}
                  providers={data.providers}
                  {connectedProvider}
                  {dirtyTracker}
                  onRefresh={reloadActiveScope}
                />
              {/if}
            {:else if data.scope === 'organization' && route.scope === 'organization'}
              {#if route.section === 'general'}
                <OrganizationGeneralSection
                  organization={data.organization}
                  {dirtyTracker}
                  onSaved={handleOrganizationSaved}
                />
              {:else if route.section === 'members'}
                <OrganizationMembersSection
                  organization={data.organization}
                  {dirtyTracker}
                  onChanged={handleSettingsChanged}
                />
              {:else if route.section === 'providers' && agentInventory}
                <OrganizationAgentProvidersSection
                  organization={data.organization}
                  inventory={agentInventory}
                  providerId={agentProviderId}
                  onNavigate={requestNavigateHref}
                />
              {:else if route.section === 'devices' && agentInventory}
                <OrganizationAgentDevicesSection
                  organization={data.organization}
                  inventory={agentInventory}
                  providerId={agentProviderId}
                  onNavigate={requestNavigateHref}
                />
              {:else if route.section === 'api-keys'}
                <OrganizationApiKeysSection organization={data.organization} />
              {:else if route.section === 'rules'}
                <OrganizationRulesSection organization={data.organization} />
              {:else if route.section === 'memories'}
                <OrganizationMemoriesSection organization={data.organization} />
              {:else if route.section === 'models'}
                <OrganizationModelsSection
                  organization={data.organization}
                  playgroundProjectSlug={playgroundProjectSlugFor(data.organization.id)}
                  onPlaygroundChange={handlePlaygroundChange}
                />
              {/if}
            {:else if data.scope === 'project' && route.scope === 'project'}
              {#if route.section === 'general'}
                <ProjectGeneralSection
                  project={data.project}
                  {dirtyTracker}
                  onSaved={handleProjectSaved}
                />
              {:else if route.section === 'access'}
                <ProjectAccessSection
                  project={data.project}
                  {dirtyTracker}
                  onChanged={handleSettingsChanged}
                  onOpenOrganizationSettings={handleOpenOrganizationSettings}
                />
              {:else if route.section === 'mcp'}
                <ProjectMcpSection project={data.project} />
              {:else if data.project.capabilities.canDeleteProject}
                <ProjectDangerSection project={data.project} onDeleted={handleProjectDeleted} />
              {:else}
                <SettingsSection title="Danger zone" description="Destructive actions cannot be undone.">
                  <p class="text-body text-muted-foreground" role="alert">
                    You do not have permission to delete this project.
                  </p>
                </SettingsSection>
              {/if}
            {/if}
          {/key}
        {/if}
      </div>
    </div>
  </Dialog.Content>
</Dialog.Root>

<AlertDialog.Root bind:open={() => discardDialogOpen, setDiscardDialogOpen}>
  <AlertDialog.Content class="z-(--z-popover)">
    <AlertDialog.Header>
      <AlertDialog.Title>Discard unsaved changes?</AlertDialog.Title>
      <AlertDialog.Description>
        Leaving this section will lose the edits you have not saved.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel>Keep editing</AlertDialog.Cancel>
      <Button type="button" variant="destructive" onclick={discardAndContinue}>Discard changes</Button>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
