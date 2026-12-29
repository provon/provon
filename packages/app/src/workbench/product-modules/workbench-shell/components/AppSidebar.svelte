<script lang="ts">
  import { page } from '$app/state';
  import type { Snippet } from 'svelte';
  import * as Sidebar from '$lib/components/ui/sidebar/index.js';
  import { hrefPathname, matchesRouteSection } from '../navigation-route';
  import type {
    NavItem,
    SettingsMenuGroup,
    SidebarPrimaryAction,
  } from '../navigation-types';
  import Icon from '$lib/components/ui/icon/Icon.svelte';
  import AccountMenu from './AccountMenu.svelte';
  import AgentsToolbarChip from './AgentsToolbarChip.svelte';
  import DesktopUpdateIndicator from './DesktopUpdateIndicator.svelte';

  let {
    navigation,
    workspaceSwitcher,
    primaryAction,
    taskList,
    settingsMenuGroups = [],
    authActionsEnabled = true,
    accountMenuExtension,
    accountOrganizationSwitcher,
    setupCard,
    footerActions,
  }: {
    navigation: NavItem[];
    workspaceSwitcher?: Snippet;
    primaryAction?: SidebarPrimaryAction;
    taskList?: Snippet;
    settingsMenuGroups?: SettingsMenuGroup[];
    authActionsEnabled?: boolean;
    accountMenuExtension?: Snippet;
    accountOrganizationSwitcher?: Snippet;
    setupCard?: Snippet;
    footerActions?: Snippet;
  } = $props();

  const sidebar = Sidebar.useSidebar();
  const primaryActive = $derived(
    primaryAction ? page.url.pathname === hrefPathname(primaryAction.href) : false,
  );

  function isActive(item: NavItem): boolean {
    return matchesRouteSection(item, page.url.pathname);
  }
</script>

<Sidebar.Root collapsible="offcanvas" class="border-sidebar-border">
  <Sidebar.Header data-window-drag class="px-3 py-2">
    <div class="sidebar-header-row flex items-center gap-1">
      <div class="sidebar-switcher-slot min-w-0 flex-1">
        {@render workspaceSwitcher?.()}
      </div>
      <Sidebar.Trigger
        class="relative size-8 shrink-0 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
        aria-label="Collapse sidebar"
      />
    </div>
  </Sidebar.Header>

  <Sidebar.Content class="gap-2">
    <Sidebar.Group class="py-0">
      <Sidebar.Menu>
        {#if primaryAction}
          <Sidebar.MenuItem>
            <Sidebar.MenuButton
              isActive={primaryActive}
              tooltipContent={primaryAction.label}
            >
              {#snippet child({ props })}
                <a
                  {...props}
                  href={primaryAction.href}
                  aria-current={primaryActive ? 'page' : undefined}
                  onclick={() => sidebar.setOpenMobile(false)}
                >
                  <Icon
                    icon={primaryAction.icon}
                    class="size-4 shrink-0 text-muted-foreground transition-colors group-hover/menu-button:text-sidebar-foreground group-data-[active=true]/menu-button:text-sidebar-foreground"
                  />
                  <span>{primaryAction.label}</span>
                </a>
              {/snippet}
            </Sidebar.MenuButton>
          </Sidebar.MenuItem>
        {/if}

        {#each navigation as item (item.id)}
          <Sidebar.MenuItem>
            <Sidebar.MenuButton
              isActive={isActive(item)}
              tooltipContent={item.label}
            >
              {#snippet child({ props })}
                <a
                  {...props}
                  href={item.href}
                  aria-current={isActive(item) ? 'page' : undefined}
                  onclick={() => sidebar.setOpenMobile(false)}
                >
                  <Icon
                    icon={item.icon}
                    class="size-4 shrink-0 text-muted-foreground transition-colors group-hover/menu-button:text-sidebar-foreground group-data-[active=true]/menu-button:text-sidebar-foreground"
                  />
                  <span>{item.label}</span>
                </a>
              {/snippet}
            </Sidebar.MenuButton>
          </Sidebar.MenuItem>
        {/each}
      </Sidebar.Menu>
    </Sidebar.Group>

    {@render taskList?.()}
  </Sidebar.Content>

  <Sidebar.Footer>
    <DesktopUpdateIndicator />
    <div class="flex items-center">
      <AgentsToolbarChip />
    </div>
    {@render setupCard?.()}
    <div class="flex items-center gap-1">
      <div class="min-w-0 flex-1">
        <AccountMenu
          {settingsMenuGroups}
          {authActionsEnabled}
          {accountMenuExtension}
          organizationSwitcher={accountOrganizationSwitcher}
        />
      </div>
      {@render footerActions?.()}
    </div>
  </Sidebar.Footer>
</Sidebar.Root>
