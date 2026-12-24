<script lang="ts">
  import { page } from '$app/state';
  import type { Snippet } from 'svelte';

  import { pageBreadcrumb } from '$lib/workspace/breadcrumbs';
  import type { AppMeta } from '$lib/workspace/state';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Popover from '$lib/components/ui/popover/index.js';
  import SidebarTrigger from '$lib/components/ui/sidebar/sidebar-trigger.svelte';
  import { cn } from '$lib/utils';
  import LayoutGrid from '@lucide/svelte/icons/layout-grid';
  import type {
    BreadcrumbSection,
    NavItem,
    NavIcon,
    SettingsMenuGroup,
  } from '../navigation-types';
  import type { NavigationLayout } from '../navigation-layout';
  import {
    hrefPathname,
    matchesRouteSection,
    selectActiveSection,
  } from '../navigation-route';
  import Icon from '$lib/components/ui/icon/Icon.svelte';
  import AccountMenu from './AccountMenu.svelte';
  import AgentsToolbarChip from './AgentsToolbarChip.svelte';
  import DesktopUpdateBadge from './DesktopUpdateBadge.svelte';
  import DesktopUpdateIndicator from './DesktopUpdateIndicator.svelte';

  type TopbarBreadcrumbItem = {
    label: string;
    href?: string;
    icon?: NavIcon;
  };

  let {
    layout = 'launcher',
    navigation = [],
    breadcrumbSections = [],
    settingsMenuGroups = [],
    appMeta,
    isHostWorkspace = false,
    authActionsEnabled = true,
    accountMenuExtension,
    launcherSwitcher,
    sidebarProjectSwitcher,
    topbarActions,
  } = $props<{
    layout?: NavigationLayout;
    navigation?: NavItem[];
    breadcrumbSections?: BreadcrumbSection[];
    settingsMenuGroups?: SettingsMenuGroup[];
    appMeta: AppMeta;
    isHostWorkspace?: boolean;
    authActionsEnabled?: boolean;
    /** Optional extra entries rendered at the end of the account menu. */
    accountMenuExtension?: Snippet;
    launcherSwitcher?: Snippet;
    sidebarProjectSwitcher?: Snippet;
    topbarActions?: Snippet;
  }>();

  let launcherOpen = $state(false);

  const hasLauncherItems = $derived(navigation.length > 0);

  const routeSections = $derived([
    ...navigation,
    ...breadcrumbSections,
  ]);
  const activeRoute = $derived(selectActiveSection(routeSections, page.url.pathname));
  const activeSectionLabel = $derived(
    activeRoute ? sectionBreadcrumbLabel(activeRoute) : appMeta.name,
  );
  const currentPageBreadcrumb = $derived.by(() => {
    const breadcrumb = $pageBreadcrumb;
    if (!breadcrumb || breadcrumb.pathname !== page.url.pathname) return null;
    if (breadcrumb.label === activeSectionLabel) return null;
    return breadcrumb;
  });
  /**
   * Breadcrumbs describe resource hierarchy only; project identity already
   * lives in the adjacent project switcher, so there is no synthetic project
   * root (for example Dashboard) in front of each section.
   */
  const topbarBreadcrumbs = $derived.by((): TopbarBreadcrumbItem[] => {
    const items: TopbarBreadcrumbItem[] = [];

    if (activeRoute) {
      items.push({
        label: activeSectionLabel,
        href:
          currentPageBreadcrumb && activeRoute.href && !isCurrentHref(activeRoute.href)
            ? activeRoute.href
            : undefined,
        icon: activeRoute.icon,
      });
    }

    if (currentPageBreadcrumb) {
      items.push({
        label: currentPageBreadcrumb.label,
        icon: currentPageBreadcrumb.icon ?? activeRoute?.icon,
      });
    }

    return items;
  });

  function isActive(item: NavItem): boolean {
    return matchesRouteSection(item, page.url.pathname);
  }

  function sectionBreadcrumbLabel(section: BreadcrumbSection): string {
    return section.breadcrumbLabel ?? section.label;
  }

  function isCurrentHref(href: string): boolean {
    return hrefPathname(href) === page.url.pathname;
  }
</script>

<header
  data-window-drag
  data-layout={layout}
  class="sticky top-0 z-20 flex h-14 min-h-14 shrink-0 items-center gap-2 border-b border-border/80 bg-background/85 px-4 backdrop-blur-[16px] md:px-6"
>
  <!-- Left: sidebar trigger / workspace switcher / breadcrumb -->
  <div class="flex min-w-0 items-center gap-1">
    {#if layout === 'sidebar'}
      <SidebarTrigger class="relative size-9">
        {#snippet badge()}
          <DesktopUpdateBadge />
        {/snippet}
      </SidebarTrigger>
      {#if sidebarProjectSwitcher}
        <div class="min-w-0">
          {@render sidebarProjectSwitcher()}
        </div>
      {/if}
    {:else if launcherSwitcher}
      <div class="min-w-0">
        {@render launcherSwitcher()}
      </div>
    {/if}
    {#if topbarBreadcrumbs.length > 0}
      <nav class="hidden min-w-0 items-center gap-1 text-body md:flex" aria-label="Breadcrumb">
        {#each topbarBreadcrumbs as item, index (`${item.href ?? 'current'}:${item.label}:${index}`)}
          <span class="shrink-0 text-muted-foreground opacity-60">/</span>
          {#if item.href && index < topbarBreadcrumbs.length - 1}
            <a
              href={item.href}
              class="flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-muted-foreground no-underline transition-colors hover:bg-foreground/5 hover:text-foreground"
            >
              {#if item.icon}
                <Icon icon={item.icon} class="size-3.5 shrink-0" />
              {/if}
              <span>{item.label}</span>
            </a>
          {:else}
            <span
              class={cn(
                'flex items-center gap-1.5 px-2.5 py-1.5',
                index === topbarBreadcrumbs.length - 1
                  ? 'min-w-0 font-medium text-foreground'
                  : 'shrink-0 text-muted-foreground',
              )}
            >
              {#if item.icon}
                <Icon icon={item.icon} class="size-3.5 shrink-0" />
              {/if}
              <span
                class={cn(
                  index === topbarBreadcrumbs.length - 1 ? 'min-w-0 truncate' : 'shrink-0',
                )}
              >
                {item.label}
              </span>
            </span>
          {/if}
        {/each}
      </nav>
    {/if}
  </div>

  <!-- Right: actions · launcher · avatar -->
  <div class="ml-auto flex shrink-0 items-center gap-1">
    {#if topbarActions}
      {@render topbarActions()}
    {/if}

    <AgentsToolbarChip />

    {#if layout === 'launcher' && hasLauncherItems}
      <Popover.Root bind:open={launcherOpen}>
        <Popover.Trigger openOnHover openDelay={80} closeDelay={160}>
          {#snippet child({ props })}
            <Button
              variant="ghost"
              size="icon-lg"
              class="size-9 rounded-full text-muted-foreground hover:text-foreground"
              aria-label={launcherOpen ? 'Close app launcher' : 'Open app launcher'}
              {...props}
            >
              <LayoutGrid class="size-4" />
            </Button>
          {/snippet}
        </Popover.Trigger>
        <Popover.Content
          align="end"
          sideOffset={8}
          class="z-(--z-shell-overlay) w-80 gap-0 rounded-2xl bg-muted p-2 shadow-overlay"
        >
          <div class="p-1">
            <div class="grid grid-cols-3 gap-2">
              {#each navigation as item (item.id)}
                <a
                  href={item.href}
                  onclick={() => (launcherOpen = false)}
                  class={cn(
                    'flex min-h-14 flex-col items-center justify-center gap-1 rounded-lg border border-transparent px-2 py-1.5 text-center no-underline transition-colors hover:bg-card/80',
                    isActive(item) && 'border-border bg-card shadow-xs',
                  )}
                  aria-current={isActive(item) ? 'page' : undefined}
                >
                  <span
                    class={cn(
                      'flex size-9 items-center justify-center rounded-full bg-card text-muted-foreground',
                      isActive(item) && 'bg-primary/10 text-primary',
                    )}
                  >
                    <Icon icon={item.icon} class="size-4" />
                  </span>
                  <span class="max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-caption font-medium leading-tight text-foreground">
                    {item.label}
                  </span>
                </a>
              {/each}
            </div>
          </div>
        </Popover.Content>
      </Popover.Root>
    {/if}

    {#if layout === 'launcher'}
      <DesktopUpdateIndicator variant="topbar" />
      <AccountMenu
        {settingsMenuGroups}
        {authActionsEnabled}
        {accountMenuExtension}
      />
    {/if}
  </div>
</header>
