<script lang="ts">
  /**
   * Unified gateway model selector.
   *
   * A searchable combobox over `GatewayModelOption[]`: the trigger shows the
   * provider icon and selected model, the popover adds type-ahead filtering,
   * a check on the active model, and a "Manage models" shortcut to the
   * project's providers page. Every Workbench page that picks a
   * gateway inference model must use this component rather than wiring its
   * own select.
   */
  import { tick } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { Command as CommandPrimitive } from 'bits-ui';
  import * as Popover from '$lib/components/ui/popover';
  import * as Command from '$lib/components/ui/command';
  import { cn } from '$lib/utils';
  import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
  import { workspaceOrganizationRoutes } from '$lib/workspace/organization-routes';
  import { activeOrganization } from '$lib/workspace/state';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Search from '@lucide/svelte/icons/search';
  import Settings from '@lucide/svelte/icons/settings';

  interface Props {
    /** Selected gateway model route value (`provider/model`). */
    value: string;
    options: GatewayModelOption[];
    disabled?: boolean;
    id?: string;
    onValueChange?: (value: string) => void;
    class?: string;
    /** `field` is a bordered form control; `ghost` embeds in a card header. */
    variant?: 'field' | 'ghost';
    placeholder?: string;
    searchPlaceholder?: string;
    /** Override the "Manage models" destination, or pass `null` to hide it. */
    manageHref?: string | null;
  }

  let {
    value = $bindable(),
    options,
    disabled = false,
    id,
    onValueChange,
    class: className = '',
    variant = 'field',
    placeholder = 'Select model',
    searchPlaceholder = 'Search models...',
    manageHref,
  }: Props = $props();

  let open = $state(false);
  let search = $state('');
  let searchInput = $state<HTMLInputElement | null>(null);

  const selected = $derived(
    options.find((option) => option.value.toLowerCase() === value.toLowerCase()) ?? null,
  );

  /**
   * Options rendered in the dropdown.
   *
   * Unavailable third-party models are hidden, but the bare `auto` Auto Router
   * option is always shown — disabled with a reason when Auto Router is off or
   * has no compatible model — because it is the first-party routing default and
   * a feature whose status users should be able to see.
   */
  const selectableOptions = $derived(
    options.filter((option) => option.available !== false || option.source === 'auto-router'),
  );

  const resolvedManageHref = $derived(
    manageHref === undefined
      ? ($activeOrganization ? workspaceOrganizationRoutes.models($activeOrganization.slug) : null)
      : manageHref,
  );

  function isSelectable(option: GatewayModelOption): boolean {
    return option.available !== false;
  }

  function handleOpenChange(next: boolean): void {
    open = next;
    if (next) {
      void tick().then(() => searchInput?.focus());
    } else {
      search = '';
    }
  }

  function selectOption(option: GatewayModelOption): void {
    if (!isSelectable(option)) return;
    value = option.value;
    onValueChange?.(option.value);
    search = '';
    open = false;
  }

  async function manageModels(): Promise<void> {
    search = '';
    open = false;
    if (resolvedManageHref) await goto(resolvedManageHref);
  }

  const triggerBase =
    'flex items-center rounded-md font-medium outline-none transition-colors disabled:pointer-events-none disabled:opacity-50';
  const variantClasses = $derived(
    variant === 'ghost'
      ? 'h-7 min-w-0 flex-1 gap-1.5 border-0 bg-transparent px-1.5 text-left text-label font-semibold shadow-none hover:bg-muted focus-visible:ring-0 [&_img]:size-4'
      : 'h-8 w-full gap-1.5 rounded-md border border-input bg-input/20 px-2 text-left text-body dark:bg-input/30 hover:bg-input/30 dark:hover:bg-input/50 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 [&_img]:size-4',
  );
</script>

<Popover.Root {open} onOpenChange={handleOpenChange}>
  <Popover.Trigger {id} {disabled} class={cn(triggerBase, variantClasses, className)}>
    {#if selected?.iconHref}
      <span
        class="flex size-5 shrink-0 items-center justify-center rounded-md border bg-muted dark:border-transparent dark:bg-white"
      >
        <img src={selected.iconHref} alt="" aria-hidden="true" />
      </span>
    {/if}
    <span
      class={cn(
        'min-w-0 flex-1 truncate',
        variant === 'ghost' ? 'text-label' : 'text-body',
        !selected && 'text-muted-foreground',
      )}
      title={selected?.modelLabel ?? value}
    >
      {selected?.modelLabel ?? (value || placeholder)}
    </span>
    <ChevronDown
      class={cn(
        'shrink-0 text-muted-foreground transition-transform duration-150',
        variant === 'ghost' ? 'size-3.5' : 'size-4',
        open && 'rotate-180',
      )}
    />
  </Popover.Trigger>

  <Popover.Content
    align="start"
    sideOffset={6}
    class="w-auto min-w-(--bits-popover-anchor-width) max-w-[min(24rem,calc(100vw-2rem))] gap-0 rounded-xl p-1.5"
  >
    <Command.Root
      label="Models"
      loop
      class="flex w-full flex-col gap-1 rounded-none bg-transparent p-0 shadow-none"
    >
      <div class="relative rounded-lg bg-muted/60 dark:bg-muted/40">
        <Search
          class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <CommandPrimitive.Input
          bind:ref={searchInput}
          bind:value={search}
          placeholder={searchPlaceholder}
          class="h-8 w-full border-0 bg-transparent pl-9 pr-3 text-body font-medium outline-none placeholder:font-normal placeholder:text-muted-foreground focus-visible:ring-0"
        />
      </div>

      <Command.List class="max-h-64 overflow-y-auto p-0">
        {#each selectableOptions as option (option.value)}
          {@const selectable = isSelectable(option)}
          <Command.Item
            value={option.value}
            keywords={[option.modelLabel, option.providerLabel, option.model]}
            disabled={!selectable}
            data-checked={option.value.toLowerCase() === value.toLowerCase() ? 'true' : 'false'}
            title={selectable ? option.modelLabel : (option.disabledReason ?? option.modelLabel)}
            onSelect={() => selectOption(option)}
            class={cn(
              'min-h-8 gap-2 rounded-lg px-2 py-1.5 text-body font-medium',
              !selectable && 'text-muted-foreground',
            )}
          >
            {#if option.iconHref}
              <span class="flex size-5 shrink-0 items-center justify-center rounded-md border bg-muted dark:border-transparent dark:bg-white">
                <img src={option.iconHref} alt="" aria-hidden="true" class="size-4" />
              </span>
            {/if}
            <span class="min-w-0 flex-1 truncate">{option.modelLabel}</span>
          </Command.Item>
        {/each}
        <Command.Empty class="py-4 text-body text-muted-foreground">No models found.</Command.Empty>
      </Command.List>

      {#if resolvedManageHref}
        <Command.Separator forceMount class="-mx-1.5 my-1" />
        <Command.Item
          forceMount
          value="manage-models"
          class="min-h-8 gap-2 rounded-lg px-2 py-1.5 text-body font-medium text-muted-foreground"
          onSelect={manageModels}
        >
          <Settings class="size-4 shrink-0" />
          <span>Manage models</span>
        </Command.Item>
      {/if}
    </Command.Root>
  </Popover.Content>
</Popover.Root>
