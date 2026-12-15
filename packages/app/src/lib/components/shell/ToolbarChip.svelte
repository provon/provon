<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Button, type ButtonProps, type ButtonVariant } from '$lib/components/ui/button';
  import { cn } from '$lib/utils';

  /**
   * Shared toolbar action chip: icon + text pill that collapses to an icon
   * square through the `.toolbar-bar` container-query contract in app.css.
   *
   * This is the single atom for page-level toolbar actions (the Guardrails
   * `gh-chip` pattern productized). It is intentionally presentational: it
   * renders the ui `Button` and forwards every button prop (including bits-ui
   * trigger props and event handlers), so callers keep their own
   * Tooltip/Popover/Dropdown composition via the `child` snippet. It does not
   * own a Tooltip, which would nest badly inside bits-ui trigger children.
   *
   * Density is driven by the nearest `.toolbar-bar` container width and each
   * chip's `priority` (see the tiered `@container` rules in app.css):
   * `low` labels collapse first, `high` labels last.
   */
  type ToolbarChipPriority = 'high' | 'normal' | 'low';
  type ToolbarChipCountTone = 'muted' | 'primary' | 'warning' | 'danger';

  type ToolbarChipProps = ButtonProps & {
    /** Visible text and fallback accessible name. */
    label: string;
    /** Leading icon content (a lucide component or custom markup). */
    icon?: Snippet;
    /** Inline count; becomes a corner bubble when the chip collapses. */
    count?: string | number | null;
    countTone?: ToolbarChipCountTone;
    /** Persistent pressed/selected wash (toggle actions). */
    active?: boolean;
    /** Small primary status dot (e.g. auto-refresh enabled). */
    dot?: boolean;
    /** Warning corner marker rendered as an exclamation bubble. */
    alert?: boolean;
    priority?: ToolbarChipPriority;
    variant?: ButtonVariant;
    /** Collapse label only; keep sizing to custom icon content (avatar stack). */
    fitContent?: boolean;
  };

  let {
    label,
    icon,
    count = null,
    countTone = 'muted',
    active = false,
    dot = false,
    alert = false,
    priority = 'normal',
    variant = 'ghost',
    fitContent = false,
    class: className,
    'aria-label': ariaLabelProp,
    ...rest
  }: ToolbarChipProps = $props();

  const hasCount = $derived(count !== null && count !== undefined && count !== '');

  const countToneClass = $derived(
    countTone === 'primary'
      ? 'text-primary'
      : countTone === 'warning'
        ? 'text-warning-muted-foreground'
        : countTone === 'danger'
          ? 'text-destructive'
          : 'text-muted-foreground',
  );

  // A caller-provided aria-label (often dynamic, e.g. "Hide trace volume")
  // wins; otherwise the visible label survives the CSS collapse because
  // `display:none` would remove it from the accessibility tree.
  const ariaLabel = $derived(ariaLabelProp ?? label);

  const chipClass = $derived(
    cn(
      'toolbar-chip h-8 gap-1.5 rounded-full px-3 text-label font-medium shadow-none',
      'text-muted-foreground hover:text-foreground',
      active && 'bg-foreground/5 text-foreground hover:bg-foreground/5 hover:text-foreground aria-expanded:bg-foreground/5',
      fitContent && 'toolbar-chip--fit-content',
      className,
    ),
  );
</script>

<Button
  {...rest}
  {variant}
  size="sm"
  aria-label={ariaLabel}
  data-priority={priority}
  class={chipClass}
>
  {#if icon}
    {@render icon()}
  {/if}
  <span class="toolbar-chip-label">{label}</span>
  {#if hasCount}
    <span class={cn('toolbar-chip-count text-micro font-medium', countToneClass)} data-tone={countTone}>
      {count}
    </span>
  {/if}
  {#if dot}
    <span class="toolbar-chip-dot" aria-hidden="true"></span>
  {/if}
  {#if alert}
    <span class="toolbar-chip-alert" aria-hidden="true">!</span>
  {/if}
</Button>
