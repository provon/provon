<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import type { AppMeta } from '$lib/workspace/state';
  import * as Sidebar from '$lib/components/ui/sidebar/index.js';
  import TopNav from './TopNav.svelte';
  import AppSidebar from './AppSidebar.svelte';
  import SidebarResizeHandle from './SidebarResizeHandle.svelte';
  import type {
    BreadcrumbSection,
    NavItem,
    SettingsMenuGroup,
    SidebarPrimaryAction,
  } from '../navigation-types';
  import { navigationLayout } from '../navigation-layout';
  import { hydrateSidebarWidth, sidebarResizing, sidebarWidth } from '../sidebar-width';

  let {
    navigation = [],
    breadcrumbSections = [],
    sidebarPrimaryAction,
    settingsMenuGroups = [],
    appMeta,
    isHostWorkspace = false,
    authActionsEnabled = true,
    accountMenuExtension,
    shellOverlayExtension,
    launcherSwitcher,
    sidebarHeaderSwitcher,
    sidebarProjectSwitcher,
    topbarActions,
    children,
  } = $props<{
    navigation?: NavItem[];
    breadcrumbSections?: BreadcrumbSection[];
    sidebarPrimaryAction?: SidebarPrimaryAction;
    settingsMenuGroups?: SettingsMenuGroup[];
    appMeta: AppMeta;
    isHostWorkspace?: boolean;
    authActionsEnabled?: boolean;
    /** Optional extra entries rendered at the end of the account menu. */
    accountMenuExtension?: Snippet;
    /** Optional root-level overlay (dialogs, global controls) outside page content. */
    shellOverlayExtension?: Snippet;
    /** Workspace + project switcher cluster rendered in the launcher top bar. */
    launcherSwitcher?: Snippet;
    /** Workspace switcher rendered in the sidebar header. */
    sidebarHeaderSwitcher?: Snippet;
    /** Project switcher rendered in the sidebar-mode top bar. */
    sidebarProjectSwitcher?: Snippet;
    topbarActions?: Snippet;
    children?: Snippet;
  }>();

  onMount(hydrateSidebarWidth);
</script>

{#if $navigationLayout === 'sidebar'}
  <Sidebar.Provider
    class="h-svh min-h-0 overflow-hidden bg-background"
    style="--sidebar-width: {$sidebarWidth}px"
    data-sidebar-resizing={$sidebarResizing ? '' : undefined}
  >
    <SidebarResizeHandle />

    <AppSidebar
      {navigation}
      workspaceSwitcher={sidebarHeaderSwitcher}
      primaryAction={sidebarPrimaryAction}
      {settingsMenuGroups}
      {authActionsEnabled}
      {accountMenuExtension}
    />

    <Sidebar.Inset class="min-h-0 overflow-hidden bg-background">
      <TopNav
        layout="sidebar"
        {navigation}
        {breadcrumbSections}
        {settingsMenuGroups}
        {appMeta}
        {isHostWorkspace}
        {authActionsEnabled}
        accountMenuExtension={accountMenuExtension}
        sidebarProjectSwitcher={sidebarProjectSwitcher}
        {topbarActions}
      />

      <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
        {@render children?.()}
      </div>
    </Sidebar.Inset>
  </Sidebar.Provider>
{:else}
  <div class="flex h-svh min-h-0 flex-col overflow-hidden bg-background">
    <TopNav
      layout="launcher"
      {navigation}
      {breadcrumbSections}
      {settingsMenuGroups}
      {appMeta}
      {isHostWorkspace}
      {authActionsEnabled}
      accountMenuExtension={accountMenuExtension}
      launcherSwitcher={launcherSwitcher}
      {topbarActions}
    />

    <main class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
      {@render children?.()}
    </main>
  </div>
{/if}

{@render shellOverlayExtension?.()}
