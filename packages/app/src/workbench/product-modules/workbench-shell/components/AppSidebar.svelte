<script lang="ts">
  import { page } from '$app/state';
  import type { Snippet } from 'svelte';
  import * as Sidebar from '$lib/components/ui/sidebar/index.js';
  import { matchesRouteSection } from '../navigation-route';
  import type {
    NavItem,
    SettingsMenuGroup,
    SidebarPrimaryAction,
  } from '../navigation-types';
  import Icon from '$lib/components/ui/icon/Icon.svelte';
  import AccountMenu from './AccountMenu.svelte';
  import DesktopUpdateIndicator from './DesktopUpdateIndicator.svelte';

  let {
    navigation,
    workspaceSwitcher,
    primaryAction,
    settingsMenuGroups = [],
    authActionsEnabled = true,
    accountMenuExtension,
  }: {
    navigation: NavItem[];
    workspaceSwitcher?: Snippet;
    primaryAction?: SidebarPrimaryAction;
    settingsMenuGroups?: SettingsMenuGroup[];
    authActionsEnabled?: boolean;
    accountMenuExtension?: Snippet;
  } = $props();

  const sidebar = Sidebar.useSidebar();

  function isActive(item: NavItem): boolean {
    return matchesRouteSection(item, page.url.pathname);
  }
</script>

<Sidebar.Root collapsible="offcanvas" class="border-sidebar-border">
  <Sidebar.Header data-window-drag>
    {@render workspaceSwitcher?.()}
  </Sidebar.Header>

  <Sidebar.Content>
    {#if primaryAction}
      <Sidebar.Group>
        <Sidebar.Menu>
          <Sidebar.MenuItem>
            <Sidebar.MenuButton
              variant="outline"
              class="font-medium"
              tooltipContent={primaryAction.label}
            >
              {#snippet child({ props })}
                <a
                  {...props}
                  href={primaryAction.href}
                  onclick={() => sidebar.setOpenMobile(false)}
                >
                  <Icon icon={primaryAction.icon} class="size-4 shrink-0" />
                  <span>{primaryAction.label}</span>
                </a>
              {/snippet}
            </Sidebar.MenuButton>
          </Sidebar.MenuItem>
        </Sidebar.Menu>
      </Sidebar.Group>
    {/if}

    <Sidebar.Group>
      <Sidebar.Menu>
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
  </Sidebar.Content>

  <Sidebar.Footer>
    <DesktopUpdateIndicator variant="sidebar" />
    <AccountMenu
      variant="sidebar"
      {settingsMenuGroups}
      {authActionsEnabled}
      {accountMenuExtension}
    />
  </Sidebar.Footer>
</Sidebar.Root>
