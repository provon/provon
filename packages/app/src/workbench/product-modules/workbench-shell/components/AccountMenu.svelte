<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import type { Snippet } from 'svelte';
  import { toast } from 'svelte-sonner';
  import { resetMode, setMode, userPrefersMode } from 'mode-watcher';

  import { signOutOfWorkspace } from '$lib/auth/workspace-auth-client';
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Avatar from '$lib/components/ui/avatar/index.js';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
  import { cn } from '$lib/utils';
  import BookOpen from '@lucide/svelte/icons/book-open';
  import ChevronsUpDown from '@lucide/svelte/icons/chevrons-up-down';
  import House from '@lucide/svelte/icons/house';
  import LogOut from '@lucide/svelte/icons/log-out';
  import MessageSquareText from '@lucide/svelte/icons/message-square-text';
  import Monitor from '@lucide/svelte/icons/monitor';
  import Newspaper from '@lucide/svelte/icons/newspaper';
  import Moon from '@lucide/svelte/icons/moon';
  import PanelsTopLeft from '@lucide/svelte/icons/panels-top-left';
  import Sun from '@lucide/svelte/icons/sun';
  import SunMoon from '@lucide/svelte/icons/sun-moon';
  import type { SettingsMenuGroup } from '../navigation-types';
  import Icon from '$lib/components/ui/icon/Icon.svelte';
  import { openSettings } from '../../settings/settings-url';
  import NavigationLayoutSwitch from './NavigationLayoutSwitch.svelte';
  import {
    accountMenuExtensionEnabled,
    AccountMenuExtension,
  } from '$workbench/account-menu-extension';

  let {
    variant = 'topbar',
    settingsMenuGroups = [],
    authActionsEnabled = true,
    accountMenuExtension,
  }: {
    /** `topbar` renders the avatar trigger; `sidebar` renders a full-width identity row. */
    variant?: 'topbar' | 'sidebar';
    settingsMenuGroups?: SettingsMenuGroup[];
    authActionsEnabled?: boolean;
    /** Optional extra entries rendered at the end of the account menu. */
    accountMenuExtension?: Snippet;
  } = $props();

  let signOutPending = $state(false);

  const user = $derived(page.data.session?.user);
  const userName = $derived(
    authActionsEnabled ? user?.name || user?.email || 'User' : 'Workspace',
  );
  const userEmail = $derived(authActionsEnabled ? user?.email || '' : '');
  const userInitials = $derived(
    userName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || 'U',
  );

  type ThemeMode = 'light' | 'dark' | 'system';
  const themeOptions: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
    { value: 'system', label: 'System', icon: Monitor },
    { value: 'light', label: 'Light', icon: Sun },
    { value: 'dark', label: 'Dark', icon: Moon },
  ];
  const themeMode = $derived<ThemeMode>(userPrefersMode.current);

  function selectThemeMode(next: ThemeMode): void {
    if (next === 'system') {
      resetMode();
    } else {
      setMode(next);
    }
  }

  const settingsMenuItemClass = 'h-8 cursor-pointer gap-2 rounded-md px-3 py-0';
  const settingsMenuLinkClass =
    'flex h-full w-full items-center gap-2 text-body leading-none text-inherit no-underline';

  async function signOut(): Promise<void> {
    if (!authActionsEnabled || signOutPending) return;
    signOutPending = true;
    try {
      const result = await signOutOfWorkspace({ callbackUrl: '/login' });
      if (!result.ok) {
        if (!result.cancelled) {
          toast.error('Sign out failed', { description: result.error });
        }
        return;
      }
      window.location.assign(result.redirectTo);
    } catch (error) {
      toast.error('Sign out failed', {
        description: error instanceof Error ? error.message : 'Try again.',
      });
    } finally {
      signOutPending = false;
    }
  }
</script>

<DropdownMenu.Root>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}
      {#if variant === 'sidebar'}
        <button
          {...props}
          type="button"
          class="flex h-9 w-full items-center gap-2.5 rounded-md px-3 text-left text-body transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
          aria-label="Account menu"
        >
          <Avatar.Root class="size-7 !rounded-full bg-transparent after:!rounded-full">
            {#if user?.image}
              <Avatar.Image src={user.image} alt={userName} class="!rounded-full" />
            {/if}
            <Avatar.Fallback class="!rounded-full bg-muted text-micro font-medium tracking-tight text-muted-foreground">
              {userInitials}
            </Avatar.Fallback>
          </Avatar.Root>
          <span class="min-w-0 flex-1 truncate">{userName}</span>
          <ChevronsUpDown class="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      {:else}
        <Button variant="ghost" class="h-9 gap-1.5 rounded-full px-1.5" aria-label="Account menu" {...props}>
          <Avatar.Root class="size-7 !rounded-full bg-transparent after:!rounded-full">
            {#if user?.image}
              <Avatar.Image src={user.image} alt={userName} class="!rounded-full" />
            {/if}
            <Avatar.Fallback class="!rounded-full bg-muted text-micro font-medium tracking-tight text-muted-foreground">
              {userInitials}
            </Avatar.Fallback>
          </Avatar.Root>
          <ChevronsUpDown class="hidden size-3.5 shrink-0 text-muted-foreground sm:inline" />
        </Button>
      {/if}
    {/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content
    class="z-(--z-shell-overlay) w-64 overflow-hidden p-1.5"
    align={variant === 'sidebar' ? 'start' : 'end'}
    side={variant === 'sidebar' ? 'top' : 'bottom'}
    sideOffset={8}
  >
    <DropdownMenu.Label class="p-0 font-normal">
      <div class="flex items-center gap-3 rounded-lg px-2 py-2.5 text-left text-subhead">
        <Avatar.Root class="size-9 !rounded-full bg-transparent after:!rounded-full">
          {#if user?.image}
            <Avatar.Image src={user.image} alt={userName} class="!rounded-full" />
          {/if}
          <Avatar.Fallback class="!rounded-full bg-muted text-label font-medium tracking-tight text-muted-foreground">
            {userInitials}
          </Avatar.Fallback>
        </Avatar.Root>
        <div class="grid min-w-0 flex-1 text-left leading-none">
          <span class="truncate text-subhead font-medium text-foreground">{userName}</span>
          {#if userEmail}
            <span class="mt-1 truncate text-label text-muted-foreground">{userEmail}</span>
          {/if}
        </div>
      </div>
    </DropdownMenu.Label>
    {#each settingsMenuGroups as group (group.id)}
      <DropdownMenu.Separator />
      <DropdownMenu.Group aria-label={group.id === 'account' ? 'Settings' : 'Workspace settings'}>
        {#each group.items as item (item.id)}
          <DropdownMenu.Item
            class={settingsMenuItemClass}
            onSelect={() => {
              if (item.settings) {
                openSettings(item.href);
                return;
              }
              void goto(item.href);
            }}
          >
            <span class={settingsMenuLinkClass}>
              <Icon icon={item.icon} class="size-4" />
              {item.label}
              {#if item.shortcut}
                <span class="ml-auto text-micro text-muted-foreground">{item.shortcut}</span>
              {/if}
            </span>
          </DropdownMenu.Item>
        {/each}
      </DropdownMenu.Group>
    {/each}
    <DropdownMenu.Separator />
    <DropdownMenu.Group aria-label="Help and session">
      <DropdownMenu.Item
        class={settingsMenuItemClass}
        onSelect={() => window.open('https://docs.provon.dev', '_blank', 'noopener,noreferrer')}
      >
        <span class={settingsMenuLinkClass}><BookOpen class="size-4" />Docs</span>
      </DropdownMenu.Item>
      <DropdownMenu.Item
        class={settingsMenuItemClass}
        onSelect={() => window.open('https://blog.provon.dev/', '_blank', 'noopener,noreferrer')}
      >
        <span class={settingsMenuLinkClass}><Newspaper class="size-4" />Blog</span>
      </DropdownMenu.Item>
      <DropdownMenu.Item
        class={settingsMenuItemClass}
        onSelect={() =>
          window.open('https://github.com/provon/provon/issues/new', '_blank', 'noopener,noreferrer')}
      >
        <span class={settingsMenuLinkClass}><MessageSquareText class="size-4" />Feedback</span>
      </DropdownMenu.Item>
      <DropdownMenu.Item
        class={settingsMenuItemClass}
        onSelect={() => window.open('https://provon.dev/', '_blank', 'noopener,noreferrer')}
      >
        <span class={settingsMenuLinkClass}><House class="size-4" />Home</span>
      </DropdownMenu.Item>
      {#if authActionsEnabled}
        <DropdownMenu.Item class={settingsMenuItemClass} disabled={signOutPending} onSelect={() => void signOut()}>
          <span class={settingsMenuLinkClass}>
            <LogOut class="size-4" />{signOutPending ? 'Signing out...' : 'Log out'}
          </span>
        </DropdownMenu.Item>
      {/if}
    </DropdownMenu.Group>
    {#if accountMenuExtension}
      <DropdownMenu.Separator />
      <div class="p-1">
        {@render accountMenuExtension()}
      </div>
    {/if}
    {#if accountMenuExtensionEnabled}
      <AccountMenuExtension />
    {/if}
    <DropdownMenu.Separator />
    <div class="space-y-1 pb-1.5 pt-1">
      <div class="flex items-center justify-between gap-3 px-3">
        <span class="flex items-center gap-2 text-label font-medium text-foreground">
          <SunMoon class="size-4" />
          Theme
        </span>
        <div
          class="flex h-8 gap-1 rounded-full border border-border/80 bg-muted p-0.5"
          role="group"
          aria-label="Theme"
        >
          {#each themeOptions as option (option.value)}
            <button
              type="button"
              class={cn(
                'flex h-full w-7 items-center justify-center rounded-full border border-transparent text-muted-foreground transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30',
                themeMode === option.value
                  ? 'border-border bg-card text-foreground shadow-xs'
                  : 'hover:bg-card/60 hover:text-foreground active:bg-card/80',
              )}
              aria-label={`Use ${option.label.toLowerCase()} theme`}
              aria-pressed={themeMode === option.value}
              title={option.label}
              onclick={() => selectThemeMode(option.value)}
            >
              <option.icon class="size-3.5" />
            </button>
          {/each}
        </div>
      </div>
      <div class="flex items-center justify-between gap-3 px-3">
        <span class="flex items-center gap-2 text-label font-medium text-foreground">
          <PanelsTopLeft class="size-4" />
          Navigation
        </span>
        <NavigationLayoutSwitch />
      </div>
    </div>
  </DropdownMenu.Content>
</DropdownMenu.Root>
