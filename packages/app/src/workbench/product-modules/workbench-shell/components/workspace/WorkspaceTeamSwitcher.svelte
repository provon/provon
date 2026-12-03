<script lang="ts">
  import type { Organization } from '$lib/workspace/state';
  import { goto } from '$app/navigation';
  import { page } from '$app/stores';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
  import { Button } from '$lib/components/ui/button/index.js';
  import Plus from '@lucide/svelte/icons/plus';
  import ChevronsUpDown from '@lucide/svelte/icons/chevrons-up-down';
  import Settings from '@lucide/svelte/icons/settings';
  import CreateOrganizationFlowDialog from './CreateOrganizationFlowDialog.svelte';
  import { organizationSettingsHref } from '../../../settings/settings-route';
  import { openSettings } from '../../../settings/settings-url';
  import { capacityGate } from '$lib/workspace/capacity-gate';

  let {
    organizations,
    activeOrganization,
    onOrganizationSelect,
    onProjectSelect,
    variant = 'topbar',
  }: {
    organizations: Organization[];
    activeOrganization: Organization | undefined;
    onOrganizationSelect: (orgId: string) => void;
    onProjectSelect: (projectId: string) => void;
    variant?: 'topbar' | 'sidebar';
  } = $props();

  let createOrgDialogOpen = $state(false);
  let orgMenuOpen = $state(false);
  let createOrganizationIntentConsumed = $state(false);

  const activeOrganizationLabel = $derived(activeOrganization?.name || 'Loading...');
  const organizationGate = $derived($capacityGate);
  const organizationBlocked = $derived(!organizationGate.canCreateOrganization);
  const createOrganizationLabel = $derived(
    organizationBlocked ? 'Upgrade to add an organization' : 'Create organization',
  );
  const createOrganizationDescription = $derived(
    organizationGate.organizationMessage
      ?? organizationGate.organizationLimit != null
        ? `${organizationGate.organizationCount ?? 0} of ${organizationGate.organizationLimit} organizations`
        : organizationBlocked
          ? 'Organization limit reached'
          : 'Separate workspace',
  );

  $effect(() => {
    if (
      createOrganizationIntentConsumed ||
      organizationBlocked ||
      $page.url.searchParams.get('createOrganization') !== '1'
    ) {
      return;
    }

    createOrganizationIntentConsumed = true;
    createOrgDialogOpen = true;
    const next = new URL($page.url);
    next.searchParams.delete('createOrganization');
    void goto(`${next.pathname}${next.search}`, {
      replaceState: true,
      noScroll: true,
      keepFocus: true,
    });
  });

  const triggerClass = $derived(
    variant === 'sidebar'
      ? 'h-9 w-full justify-start gap-2.5 rounded-md border-0 px-3 text-body font-medium text-sidebar-foreground shadow-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground'
      : 'h-9 max-w-64 gap-2 rounded-md px-2.5 text-body font-medium text-sidebar-foreground/80 shadow-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground',
  );
  const contentClass = $derived(
    variant === 'sidebar'
      ? 'w-[--bits-dropdown-menu-anchor-width] min-w-56 overflow-hidden'
      : 'w-64 overflow-hidden',
  );
  const labelClass = $derived(
    variant === 'sidebar'
      ? 'min-w-0 flex-1 truncate text-left leading-none'
      : 'min-w-0 truncate text-left leading-none',
  );

  function chooseOrganization(orgId: string): void {
    onOrganizationSelect(orgId);
    orgMenuOpen = false;
  }

  function openOrganizationSettings(orgId: string): void {
    orgMenuOpen = false;
    const organization = organizations.find((candidate) => candidate.id === orgId);
    openSettings(organizationSettingsHref(organization?.slug ?? orgId, 'general'));
  }

  function handleCreateOrganizationIntent(): void {
    orgMenuOpen = false;
    createOrgDialogOpen = true;
  }

  function openOrganizationUpgrade(): void {
    orgMenuOpen = false;
    if (!organizationGate.organizationActionHref) return;
    void goto(organizationGate.organizationActionHref);
  }
</script>

{#snippet orgIcon(name: string, active = false)}
  <span
    class="flex size-6 shrink-0 items-center justify-center rounded-full text-caption font-medium transition-colors
      {active
        ? 'bg-primary !text-primary-foreground'
        : 'bg-muted !text-muted-foreground'}"
  >
    {name ? name.charAt(0).toUpperCase() : 'O'}
  </span>
{/snippet}

<DropdownMenu.Root bind:open={orgMenuOpen}>
  <DropdownMenu.Trigger>
    {#snippet child({ props: triggerProps })}
      <Button {...triggerProps} variant="ghost" class={triggerClass}>
        {@render orgIcon(activeOrganizationLabel, true)}
        <span class={labelClass}>
          {activeOrganizationLabel}
        </span>
        <ChevronsUpDown class="size-3.5 shrink-0 text-muted-foreground" />
      </Button>
    {/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content
    class={contentClass}
    align="start"
    side="bottom"
    sideOffset={8}
  >
    <DropdownMenu.Label class="px-2 py-1.5 text-caption font-medium text-muted-foreground">
      Organizations
    </DropdownMenu.Label>

    {#each organizations as org (org.id)}
      <DropdownMenu.Item
        onclick={() => chooseOrganization(org.id)}
        class={`min-h-8 cursor-pointer gap-3 rounded-md p-2 group ${org.id === activeOrganization?.id ? 'bg-sidebar-accent' : ''}`}
      >
        {@render orgIcon(org.name, org.id === activeOrganization?.id)}
        <span class="min-w-0 flex-1 leading-none">
          <span
            class="block truncate text-body"
            class:font-semibold={org.id === activeOrganization?.id}
            class:font-medium={org.id !== activeOrganization?.id}
          >
            {org.name}
          </span>
        </span>
        <button
          type="button"
          onclick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            openOrganizationSettings(org.id);
          }}
          class="ml-auto flex size-6 shrink-0 items-center justify-center self-center rounded-md text-muted-foreground opacity-0 transition-[opacity,background-color,color] hover:bg-background hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none group-hover:opacity-100 group-data-[highlighted]:opacity-100"
          aria-label={`Open ${org.name} settings`}
          title="Organization settings"
        >
          <Settings class="size-3.5" />
        </button>
      </DropdownMenu.Item>
    {/each}

    <DropdownMenu.Separator />

    <DropdownMenu.Item
      class="min-h-8 cursor-pointer gap-3 rounded-md p-2"
      onclick={organizationBlocked ? openOrganizationUpgrade : handleCreateOrganizationIntent}
    >
      <span class="flex size-6 shrink-0 items-center justify-center rounded-full border border-border/70 bg-background transition-colors **:text-muted-foreground!">
        <Plus class="size-3.5" />
      </span>
      <span class="min-w-0 flex-1 leading-none">
        <span class="block truncate text-body font-medium text-muted-foreground">
          {createOrganizationLabel}
        </span>
        <span class="mt-1 block truncate text-micro text-muted-foreground">
          {createOrganizationDescription}
        </span>
      </span>
    </DropdownMenu.Item>
  </DropdownMenu.Content>
</DropdownMenu.Root>

<CreateOrganizationFlowDialog
  bind:open={createOrgDialogOpen}
  onProjectCreated={(project) => onProjectSelect(project.id)}
/>
