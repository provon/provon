<script lang="ts">
  import { goto } from '$app/navigation';
  import type { Organization } from '$lib/workspace/state';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
  import ChevronsUpDown from '@lucide/svelte/icons/chevrons-up-down';
  import Plus from '@lucide/svelte/icons/plus';
  import Settings from '@lucide/svelte/icons/settings';
  import { organizationSettingsHref } from '../../../settings/settings-route';
  import { openSettings } from '../../../settings/settings-url';
  import { capacityGate } from '$lib/workspace/capacity-gate';
  import { cn, identityTileClass } from '$lib/utils';

  let {
    organizations,
    activeOrganization,
    onOrganizationSelect,
    onCreateOrganization,
  }: {
    organizations: Organization[];
    activeOrganization: Organization | undefined;
    onOrganizationSelect: (organizationId: string) => void;
    onCreateOrganization: () => void;
  } = $props();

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

  function chooseOrganization(organizationId: string): void {
    onOrganizationSelect(organizationId);
  }

  function openOrganizationSettings(organizationId: string): void {
    const organization = organizations.find((candidate) => candidate.id === organizationId);
    openSettings(organizationSettingsHref(organization?.slug ?? organizationId, 'general'));
  }

  function handleCreateOrganization(): void {
    if (organizationBlocked) {
      if (organizationGate.organizationActionHref) {
        void goto(organizationGate.organizationActionHref);
      }
      return;
    }
    onCreateOrganization();
  }
</script>

{#snippet organizationTile(seed: string, name: string, small: boolean)}
  <span
    class={cn(
      'flex shrink-0 items-center justify-center rounded-full font-medium',
      small ? 'size-4 text-micro' : 'size-6 text-caption',
      identityTileClass(seed),
    )}
  >
    {name ? name.charAt(0).toUpperCase() : 'O'}
  </span>
{/snippet}

<DropdownMenu.Sub>
  <DropdownMenu.SubTrigger
    class="mt-1 -ml-1.5 h-6 min-h-0 gap-1.5 rounded-md px-1.5 py-0 text-label text-muted-foreground [&>svg:last-child]:hidden"
    aria-label="Switch organization"
  >
    {@render organizationTile(
      activeOrganization?.id ?? activeOrganizationLabel,
      activeOrganizationLabel,
      true,
    )}
    <span class="max-w-40 truncate">{activeOrganizationLabel}</span>
    <ChevronsUpDown class="size-3 shrink-0 text-muted-foreground" />
  </DropdownMenu.SubTrigger>
  <DropdownMenu.SubContent sideOffset={26} class="z-(--z-shell-overlay) w-56 rounded-xl p-1.5">
    <DropdownMenu.Label class="px-2 py-1 text-caption font-medium text-muted-foreground">
      Organizations
    </DropdownMenu.Label>

    {#each organizations as organization (organization.id)}
      <DropdownMenu.Item
        onclick={() => chooseOrganization(organization.id)}
        class={cn(
          'min-h-8 cursor-pointer gap-3 rounded-md p-2 group',
          organization.id === activeOrganization?.id && 'bg-sidebar-accent',
        )}
      >
        {@render organizationTile(organization.id, organization.name, false)}
        <span
          class="min-w-0 flex-1 truncate text-body leading-none"
          class:font-semibold={organization.id === activeOrganization?.id}
          class:font-medium={organization.id !== activeOrganization?.id}
        >
          {organization.name}
        </span>
        <button
          type="button"
          onclick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            openOrganizationSettings(organization.id);
          }}
          class="ml-auto flex size-6 shrink-0 items-center justify-center self-center rounded-md text-muted-foreground opacity-0 transition-[opacity,background-color,color] hover:bg-background hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none group-hover:opacity-100 group-data-[highlighted]:opacity-100"
          aria-label={`Open ${organization.name} settings`}
          title="Organization settings"
        >
          <Settings class="size-3.5" />
        </button>
      </DropdownMenu.Item>
    {/each}

    <DropdownMenu.Separator />

    <DropdownMenu.Item
      class="min-h-8 cursor-pointer gap-3 rounded-md p-2"
      onclick={handleCreateOrganization}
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
  </DropdownMenu.SubContent>
</DropdownMenu.Sub>
