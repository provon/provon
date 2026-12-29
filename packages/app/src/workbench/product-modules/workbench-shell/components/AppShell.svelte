<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import * as Sidebar from '$lib/components/ui/sidebar/index.js';
  import AppSidebar from './AppSidebar.svelte';
  import SidebarResizeHandle from './SidebarResizeHandle.svelte';
  import SidebarReopenTrigger from './SidebarReopenTrigger.svelte';
  import type {
    NavItem,
    SettingsMenuGroup,
    SidebarPrimaryAction,
  } from '../navigation-types';
  import { hydrateSidebarWidth, sidebarResizing, sidebarWidth } from '../sidebar-width';

  let {
    navigation = [],
    sidebarPrimaryAction,
    taskList,
    settingsMenuGroups = [],
    authActionsEnabled = true,
    accountMenuExtension,
    shellOverlayExtension,
    sidebarHeaderSwitcher,
    sidebarSetupCard,
    sidebarFooterActions,
    accountOrganizationSwitcher,
    children,
  } = $props<{
    navigation?: NavItem[];
    sidebarPrimaryAction?: SidebarPrimaryAction;
    /** Project task list rendered inside the sidebar below the navigation. */
    taskList?: Snippet;
    settingsMenuGroups?: SettingsMenuGroup[];
    authActionsEnabled?: boolean;
    /** Optional extra entries rendered at the end of the account menu. */
    accountMenuExtension?: Snippet;
    /** Optional root-level overlay (dialogs, global controls) outside page content. */
    shellOverlayExtension?: Snippet;
    /** Project switcher rendered in the sidebar header. */
    sidebarHeaderSwitcher?: Snippet;
    /** Dismissible project setup card rendered above the sidebar account row. */
    sidebarSetupCard?: Snippet;
    /** Project-scoped actions rendered beside the sidebar account row (e.g. Needs you). */
    sidebarFooterActions?: Snippet;
    /** Organization switcher rendered below the account name inside the account menu. */
    accountOrganizationSwitcher?: Snippet;
    children?: Snippet;
  }>();

  onMount(hydrateSidebarWidth);
</script>

<Sidebar.Provider
  class="h-svh min-h-0 overflow-hidden bg-background"
  style="--sidebar-width: {$sidebarWidth}px"
  data-sidebar-resizing={$sidebarResizing ? '' : undefined}
>
  <AppSidebar
    {navigation}
    workspaceSwitcher={sidebarHeaderSwitcher}
    primaryAction={sidebarPrimaryAction}
    {taskList}
    {settingsMenuGroups}
    {authActionsEnabled}
    {accountMenuExtension}
    {accountOrganizationSwitcher}
    setupCard={sidebarSetupCard}
    footerActions={sidebarFooterActions}
  />

  <Sidebar.Inset class="min-h-0 overflow-hidden bg-background">
    <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
      {@render children?.()}
    </div>
    <SidebarReopenTrigger primaryAction={sidebarPrimaryAction} />
  </Sidebar.Inset>

  <!-- Fixed chrome controls follow the drag rows in document order so their
       no-drag boxes win over page chrome drag geometry. -->
  <SidebarResizeHandle />
</Sidebar.Provider>

{@render shellOverlayExtension?.()}
