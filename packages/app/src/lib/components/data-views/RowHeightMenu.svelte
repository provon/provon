<script lang="ts">
  import { Button, type ButtonSize, type ButtonVariant } from '$lib/components/ui/button';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import { defaultRowHeight, rowHeightOptions } from './row-height-options';
  import type { RowHeight } from './types';

  type TooltipHoverProps = {
    onpointerenter?: (event: PointerEvent) => void;
    onpointerleave?: (event: PointerEvent) => void;
  };

  let {
    rowHeight = $bindable<RowHeight>(defaultRowHeight),
    buttonClass = 'h-8 w-8 shrink-0 rounded-md text-muted-foreground shadow-none hover:bg-sidebar-accent hover:text-foreground',
    showLabel = false,
    label = 'Rows',
    labelClass = '',
    size = 'icon',
    variant = 'outline',
    priority = undefined,
  }: {
    rowHeight?: RowHeight;
    buttonClass?: string;
    showLabel?: boolean;
    label?: string;
    labelClass?: string;
    size?: ButtonSize;
    variant?: ButtonVariant;
    /** Container-query collapse tier for the labeled chip trigger. */
    priority?: 'high' | 'normal' | 'low';
  } = $props();

  const selectedRowHeightOption = $derived(
    rowHeightOptions.find((option) => option.value === rowHeight) ?? rowHeightOptions[0]!,
  );

  // Icon-only mode composes a hover tooltip around the dropdown trigger. Its
  // open state is controlled so it stays hidden while the menu is open and
  // reopens deterministically when the menu is dismissed while the pointer is
  // still parked on the button (bits-ui's tooltip otherwise latches its
  // pointer-opened state and cannot reopen without a leave/enter cycle).
  let menuOpen = $state(false);
  let tooltipOpen = $state(false);
  let triggerHovered = $state(false);
  let triggerEl: HTMLElement | null = null;
  let lastPointer: { x: number; y: number } | null = null;

  // While a modal dropdown is open, bits-ui marks the layer behind it
  // pointer-events:none, which sends the trigger a spurious pointerleave and
  // blinds it until the menu closes. Track the pointer at window level so the
  // reopen check can fall back to a geometric hit test.
  $effect(() => {
    const track = (event: PointerEvent) => {
      lastPointer = { x: event.clientX, y: event.clientY };
    };
    window.addEventListener('pointermove', track, true);
    return () => window.removeEventListener('pointermove', track, true);
  });

  function pointerIsOverTrigger(): boolean {
    if (triggerHovered) return true;
    if (!triggerEl || !lastPointer) return false;
    const rect = triggerEl.getBoundingClientRect();
    return (
      lastPointer.x >= rect.left &&
      lastPointer.x <= rect.right &&
      lastPointer.y >= rect.top &&
      lastPointer.y <= rect.bottom
    );
  }

  $effect(() => {
    if (!menuOpen && pointerIsOverTrigger()) tooltipOpen = true;
  });
</script>

{#snippet menuContent()}
  <DropdownMenu.Content align="end" class="w-44 rounded-md border-border">
    <DropdownMenu.Label class="text-label font-medium">Row height</DropdownMenu.Label>
    <DropdownMenu.Separator />
    <DropdownMenu.RadioGroup bind:value={rowHeight}>
      {#each rowHeightOptions as option (option.value)}
        <DropdownMenu.RadioItem value={option.value} class={option.value === rowHeight ? 'text-foreground' : 'text-muted-foreground'}>
          <div class="flex items-center gap-2">
            <option.icon class="size-4 shrink-0" strokeWidth={option.value === rowHeight ? 2 : 1.75} />
            <span class="text-foreground">{option.label}</span>
          </div>
        </DropdownMenu.RadioItem>
      {/each}
    </DropdownMenu.RadioGroup>
  </DropdownMenu.Content>
{/snippet}

{#if showLabel}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <Button
          {variant}
          {size}
          class={buttonClass}
          data-priority={priority}
          aria-label={`Row height: ${selectedRowHeightOption.label}`}
          {...props}
        >
          {@const ActiveIcon = selectedRowHeightOption.icon}
          <ActiveIcon class="size-3.5" strokeWidth={1.75} />
          <span class={labelClass}>{label}</span>
        </Button>
      {/snippet}
    </DropdownMenu.Trigger>
    {@render menuContent()}
  </DropdownMenu.Root>
{:else}
  <Tooltip.Provider delayDuration={300}>
    <DropdownMenu.Root bind:open={menuOpen}>
      <Tooltip.Root
        open={tooltipOpen && !menuOpen}
        onOpenChange={(next) => (tooltipOpen = next)}
        disableCloseOnTriggerClick
      >
        <Tooltip.Trigger>
          {#snippet child({ props: tooltipProps })}
            {@const tooltipHover = tooltipProps as TooltipHoverProps}
            <DropdownMenu.Trigger>
              {#snippet child({ props: menuProps })}
                <Button
                  {...tooltipProps}
                  {...menuProps}
                  {variant}
                  {size}
                  class={buttonClass}
                  aria-label={`Row height: ${selectedRowHeightOption.label}`}
                  onpointerenter={(event) => {
                    tooltipHover.onpointerenter?.(event);
                    triggerEl = event.currentTarget as HTMLElement;
                    triggerHovered = true;
                  }}
                  onpointerleave={(event) => {
                    tooltipHover.onpointerleave?.(event);
                    triggerHovered = false;
                  }}
                >
                  {@const ActiveIcon = selectedRowHeightOption.icon}
                  <ActiveIcon class="size-3.5" strokeWidth={1.75} />
                </Button>
              {/snippet}
            </DropdownMenu.Trigger>
          {/snippet}
        </Tooltip.Trigger>
        <Tooltip.Content side="bottom" sideOffset={6} class="text-caption">Row height</Tooltip.Content>
      </Tooltip.Root>
      {@render menuContent()}
    </DropdownMenu.Root>
  </Tooltip.Provider>
{/if}
