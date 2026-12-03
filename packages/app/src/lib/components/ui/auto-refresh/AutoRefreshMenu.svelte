<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import { autoRefreshOptions, type AutoRefreshOption } from './auto-refresh-options';

  let {
    value = $bindable('0'),
    options = autoRefreshOptions,
    onRefresh,
    disabled = false,
    refreshing = false,
  } = $props<{
    value?: string;
    options?: AutoRefreshOption[];
    onRefresh?: () => void | Promise<void>;
    disabled?: boolean;
    refreshing?: boolean;
  }>();

  const selectedAutoRefreshShort = $derived(options.find((option: AutoRefreshOption) => option.value === value)?.short ?? 'Off');

  $effect(() => {
    const interval = Number.parseInt(value, 10);
    if (disabled || refreshing || interval <= 0 || !onRefresh) return;

    const timer = window.setInterval(() => {
      void onRefresh();
    }, interval * 1000);

    return () => window.clearInterval(timer);
  });
</script>

<div class="flex items-center">
  <Button
    variant="outline"
    size="icon"
    class="h-8 w-8 rounded-l-md rounded-r-none border-r-0 shadow-none"
    disabled={refreshing || disabled}
    onclick={() => {
      if (onRefresh) void onRefresh();
    }}
    title="Refresh"
  >
    <RefreshCw class="size-3.5 {refreshing ? 'animate-spin' : ''}" />
  </Button>
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <Button
          variant="outline"
          size="sm"
          class="h-8 w-auto gap-1 rounded-l-none rounded-r-md border-l-0 px-2 text-label font-medium shadow-none"
          {disabled}
          {...props}
        >
          <ChevronDown class="size-3.5 opacity-50" />
          {selectedAutoRefreshShort}
        </Button>
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end" class="w-48 rounded-md border-border">
      <DropdownMenu.RadioGroup bind:value>
        {#each options as option (option.value)}
          <DropdownMenu.RadioItem value={option.value}>
            {option.label}
          </DropdownMenu.RadioItem>
        {/each}
      </DropdownMenu.RadioGroup>
    </DropdownMenu.Content>
  </DropdownMenu.Root>
</div>
