<script lang="ts">
  import type { Snippet } from 'svelte';
  import { untrack } from 'svelte';
  import { slide } from 'svelte/transition';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Beaker from '@lucide/svelte/icons/beaker';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import MoreHorizontal from '@lucide/svelte/icons/more-horizontal';
  import { Switch } from '$lib/components/ui/switch';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import { cn } from '$lib/utils';
  import RuleSaveFoot from './RuleSaveFoot.svelte';
  import { RULE_FAMILY_ICONS, RULE_FAMILY_LABELS, type RuleFamily } from './rule-roster';
  import type { RuleSaveState } from './rule-save-state';
  import type { RuleStatusTone } from './rule-status';

  /** Context handed to the overflow menu so actions can reveal the editor. */
  export interface RuleCardMenuContext {
    expand: () => void;
  }

  const TILE_TONE: Record<RuleStatusTone, string> = {
    muted: 'bg-muted text-muted-foreground',
    info: 'bg-info/10 text-info',
    destructive: 'bg-destructive/10 text-destructive',
    warning: 'bg-warning/10 text-warning',
    primary: 'bg-primary/10 text-primary',
  };

  let {
    title,
    family,
    subtitle,
    enabled,
    switchLabel,
    saving = false,
    switchDisabled = false,
    initialExpanded = false,
    bodyId,
    statusTone,
    onEnabledChange,
    saveState,
    onRevert,
    onRetry,
    onTest,
    testLabel,
    testActive = false,
    chips,
    meta,
    status,
    menu,
    children,
  }: {
    title: string;
    family: RuleFamily;
    subtitle?: string;
    enabled: boolean;
    switchLabel: string;
    saving?: boolean;
    switchDisabled?: boolean;
    initialExpanded?: boolean;
    bodyId?: string;
    /** Drives the icon-tile colour and off-state dimming. */
    statusTone?: RuleStatusTone;
    onEnabledChange?: (enabled: boolean) => void;
    /** Per-card persistence state rendered as a footer inside the body. */
    saveState?: RuleSaveState;
    onRevert?: () => void;
    onRetry?: () => void;
    /** First-class per-rule test action; renders a compact beaker button. */
    onTest?: () => void;
    testLabel?: string;
    /** Highlights the test button while this rule's test surface is open. */
    testActive?: boolean;
    /** Extra chips rendered in the title row (e.g. Needs setup). */
    chips?: Snippet;
    /** Trailing content in the subtitle row (model chip, hit count). */
    meta?: Snippet;
    /** Status control rendered in the trailing cluster, before the switch. */
    status?: Snippet;
    /** Overflow menu items; receives an expand() helper. */
    menu?: Snippet<[RuleCardMenuContext]>;
    children?: Snippet;
  } = $props();

  let expanded = $state(untrack(() => initialExpanded));

  const FamilyIcon = $derived(RULE_FAMILY_ICONS[family]);
  const familyLabel = $derived(RULE_FAMILY_LABELS[family]);

  function toggleExpanded(): void {
    expanded = !expanded;
  }

  function expand(): void {
    expanded = true;
  }

  function handleEnabledChange(checked: boolean): void {
    if (checked) expand();
    onEnabledChange?.(checked);
  }
</script>

<div
  class={cn(
    'rounded-2xl border border-border/60 transition-colors hover:bg-card',
    expanded && 'bg-card',
  )}
>
  <div class="flex items-center gap-2 p-2.5 pl-3">
    <span
      class={cn(
        'flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors',
        statusTone ? TILE_TONE[statusTone] : 'bg-muted text-muted-foreground',
      )}
    >
      <FamilyIcon class="size-4" aria-hidden="true" />
      <span class="sr-only">{familyLabel}</span>
    </span>

    <div class="flex min-w-0 flex-1 flex-col">
      <div class="flex min-w-0 items-center gap-2">
        <button
          type="button"
          class={cn(
            'min-w-0 truncate rounded p-0 text-left text-subhead font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/40',
            statusTone === 'muted' && 'text-muted-foreground',
          )}
          aria-expanded={expanded}
          aria-controls={bodyId}
          onclick={toggleExpanded}
        >
          {title}
        </button>

        {@render status?.()}
        {@render chips?.()}
        {#if saving}
          <LoaderCircle class="size-3 shrink-0 animate-spin text-muted-foreground" aria-label="Saving rule" />
        {/if}
      </div>
      {#if subtitle || meta}
        <span class="mt-0.5 flex min-w-0 items-center gap-1.5 text-label text-muted-foreground">
          {#if subtitle}
            <span class="min-w-0 truncate">{subtitle}</span>
          {/if}
          {@render meta?.()}
        </span>
      {/if}
    </div>

    <button
      type="button"
      class="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
      aria-label={expanded ? `Collapse ${title}` : `Expand ${title}`}
      aria-expanded={expanded}
      aria-controls={bodyId}
      onclick={toggleExpanded}
    >
      <ChevronDown
        class={cn('size-4 transition-transform duration-150', expanded && 'rotate-180')}
      />
    </button>

    <Switch
      checked={enabled}
      size="sm"
      disabled={switchDisabled || saving}
      aria-label={switchLabel}
      onCheckedChange={handleEnabledChange}
    />

    {#if onTest}
      <button
        type="button"
        class={cn(
          'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40',
          testActive && 'bg-foreground/5 text-foreground',
        )}
        aria-label={testLabel ?? `Test ${title}`}
        aria-pressed={testActive}
        title={testLabel ?? `Test ${title}`}
        onclick={onTest}
      >
        <Beaker class="size-3.5" />
      </button>
    {/if}

    {#if menu}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <button
              {...props}
              type="button"
              class="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground"
              aria-label={`More actions for ${title}`}
            >
              <MoreHorizontal class="size-4" />
            </button>
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" class="z-(--z-popover) w-44">
          {@render menu({ expand })}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    {/if}
  </div>

  {#if expanded}
    <div id={bodyId} transition:slide={{ duration: 150 }} class="px-2 pb-2">
      {@render children?.()}
      {#if saveState}
        <RuleSaveFoot state={saveState} {onRevert} {onRetry} />
      {/if}
    </div>
  {/if}
</div>
