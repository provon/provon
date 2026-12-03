<script lang="ts">
  import type { Component } from 'svelte';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import TextSearch from '@lucide/svelte/icons/text-search';
  import { Button } from '$lib/components/ui/button';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import { cn } from '$lib/utils';

  export type SearchModeSelectorOption = {
    value: string;
    label: string;
    menuLabel?: string;
    icon?: Component;
  };

  let {
    value = $bindable(''),
    ariaLabel = 'Search scope',
    metadataOption,
    fullTextOptions = [],
    triggerClass = '',
    contentClass = '',
  }: {
    value?: string;
    ariaLabel?: string;
    metadataOption: SearchModeSelectorOption;
    fullTextOptions?: SearchModeSelectorOption[];
    triggerClass?: string;
    contentClass?: string;
  } = $props();

  let open = $state(false);
  const options = $derived([metadataOption, ...fullTextOptions]);
  const selectedOption = $derived(options.find((option) => option.value === value) ?? metadataOption);
  const selectedLabel = $derived(selectedOption.label);

  const VIEWPORT_PADDING = 8;
  const SIDE_OFFSET = 6;
  const MAX_CONTENT_HEIGHT = 336;
  const MIN_CONTENT_HEIGHT = 64;

  let triggerRef = $state<HTMLElement | null>(null);
  let contentMaxHeight = $state(MAX_CONTENT_HEIGHT);
  const contentStyle = $derived(`max-height: ${contentMaxHeight}px;`);

  $effect(() => {
    if (!open || !triggerRef || typeof window === 'undefined') return;

    updateContentMaxHeight();
    window.addEventListener('resize', updateContentMaxHeight);
    window.addEventListener('scroll', updateContentMaxHeight, true);
    window.visualViewport?.addEventListener('resize', updateContentMaxHeight);
    window.visualViewport?.addEventListener('scroll', updateContentMaxHeight);

    return () => {
      window.removeEventListener('resize', updateContentMaxHeight);
      window.removeEventListener('scroll', updateContentMaxHeight, true);
      window.visualViewport?.removeEventListener('resize', updateContentMaxHeight);
      window.visualViewport?.removeEventListener('scroll', updateContentMaxHeight);
    };
  });

  function updateContentMaxHeight(): void {
    if (!triggerRef || typeof window === 'undefined') return;
    const rect = triggerRef.getBoundingClientRect();
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
    const availableAbove = rect.top - VIEWPORT_PADDING - SIDE_OFFSET;
    const availableBelow = viewportHeight - rect.bottom - VIEWPORT_PADDING - SIDE_OFFSET;
    const availableHeight = Math.max(availableAbove, availableBelow);
    contentMaxHeight = Math.max(
      MIN_CONTENT_HEIGHT,
      Math.min(MAX_CONTENT_HEIGHT, Math.floor(availableHeight)),
    );
  }
</script>

<DropdownMenu.Root {open} onOpenChange={(next) => (open = next)}>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}
      <Button
        bind:ref={triggerRef}
        variant="ghost"
        size="sm"
        class={cn(
          "h-7 min-w-0 max-w-[8rem] rounded-md border-0 bg-transparent px-1.5 text-label font-medium justify-between gap-1 transition-colors",
          "text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/40 focus-visible:ring-offset-0",
          open && "bg-muted text-foreground",
          triggerClass,
        )}
        aria-label={`${ariaLabel}: ${selectedLabel}`}
        title={`${ariaLabel}: ${selectedLabel}`}
        {...props}
      >
        <span class="min-w-0 truncate">{selectedLabel}</span>
        <ChevronDown class={cn("size-3 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </Button>
    {/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content
    data-search-floating
    align="end"
    sideOffset={SIDE_OFFSET}
    collisionPadding={VIEWPORT_PADDING}
    style={contentStyle}
    class={cn("flex w-56 flex-col overflow-hidden rounded-lg border-border p-0 shadow-sm", contentClass)}
  >
    <DropdownMenu.RadioGroup bind:value class="min-h-0 overflow-y-auto p-1">
      {#each options as option (option.value)}
        {@const OptionIcon = option.icon ?? TextSearch}
        {@const isSelected = option.value === value}
        <DropdownMenu.RadioItem value={option.value} class="h-8 rounded-md py-0 text-label">
          <span class="flex min-w-0 items-center gap-2">
            <span class={cn("flex size-5 shrink-0 items-center justify-center rounded-md", isSelected ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground")}>
              <OptionIcon class="size-3.5" />
            </span>
            <span class={cn("min-w-0 truncate text-label font-medium", isSelected ? "text-foreground" : "text-foreground")}>{option.menuLabel ?? option.label}</span>
          </span>
        </DropdownMenu.RadioItem>
      {/each}
    </DropdownMenu.RadioGroup>
  </DropdownMenu.Content>
</DropdownMenu.Root>
