<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import TimerReset from '@lucide/svelte/icons/timer-reset';
  import { autoRefreshOptions, findAutoRefreshOption, type AutoRefreshOption } from './auto-refresh-options';

  /**
   * Borderless auto-refresh interval trigger for the shared console toolbar
   * chrome (matches the ghost icon actions in `PageToolbar`). Manual
   * "refresh now" is owned by the toolbar's own refresh action; this control
   * only chooses the polling interval. It is fully controlled: callers own the
   * selected value (so narrow-screen overflow menus can bind the same radio
   * group) and the interval timer.
   */
  let {
    value = $bindable('0'),
    options = autoRefreshOptions,
    disabled = false,
    /**
     * When provided, the trigger renders as an icon+text toolbar chip that
     * collapses via the `.toolbar-bar` container contract. Omit to keep the
     * legacy icon-only square trigger.
     */
    label = undefined,
  }: {
    value?: string;
    options?: AutoRefreshOption[];
    disabled?: boolean;
    label?: string;
  } = $props();

  const selectedOption = $derived(findAutoRefreshOption(value));
  const autoRefreshEnabled = $derived(value !== '0');
  const tooltipLabel = $derived(
    autoRefreshEnabled ? `Auto-refresh · ${selectedOption.label.replace(/^Every /, 'every ')}` : 'Auto-refresh off',
  );
</script>

<Tooltip.Provider delayDuration={300}>
  <DropdownMenu.Root>
    <Tooltip.Root disableCloseOnTriggerClick>
      <Tooltip.Trigger>
        {#snippet child({ props: tooltipProps })}
          <DropdownMenu.Trigger>
            {#snippet child({ props: menuProps })}
              <Button
                {...tooltipProps}
                {...menuProps}
                variant="ghost"
                size={label ? 'sm' : 'icon-lg'}
                {disabled}
                data-priority={label ? 'low' : undefined}
                class={label
                  ? `toolbar-chip h-8 shrink-0 gap-1.5 rounded-full px-3 text-label font-medium shadow-none ${
                      autoRefreshEnabled
                        ? 'bg-foreground/5 text-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    }`
                  : `relative shrink-0 text-muted-foreground hover:text-foreground ${
                      autoRefreshEnabled
                        ? 'bg-muted text-foreground'
                        : ''
                    }`}
                aria-label="Auto-refresh interval"
              >
                <TimerReset class="size-3.5" />
                {#if label}
                  <span class="toolbar-chip-label">{label}</span>
                {/if}
                {#if autoRefreshEnabled}
                  <span
                    class="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-primary"
                    aria-hidden="true"
                  ></span>
                {/if}
              </Button>
            {/snippet}
          </DropdownMenu.Trigger>
        {/snippet}
      </Tooltip.Trigger>
      <Tooltip.Content side="bottom" sideOffset={6} class="text-caption">{tooltipLabel}</Tooltip.Content>
    </Tooltip.Root>
    <DropdownMenu.Content align="end" sideOffset={6} class="w-48 rounded-md border-border">
      <DropdownMenu.Label class="text-caption font-medium text-muted-foreground">
        Auto-refresh
      </DropdownMenu.Label>
      <DropdownMenu.RadioGroup bind:value>
        {#each options as option (option.value)}
          <DropdownMenu.RadioItem value={option.value} class="gap-2 text-label">
            {option.label}
          </DropdownMenu.RadioItem>
        {/each}
      </DropdownMenu.RadioGroup>
    </DropdownMenu.Content>
  </DropdownMenu.Root>
</Tooltip.Provider>
