<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import * as Popover from '$lib/components/ui/popover';
  import * as Tooltip from '$lib/components/ui/tooltip';
  import CircleEqual from '@lucide/svelte/icons/circle-equal';
  import CircleGauge from '@lucide/svelte/icons/circle-gauge';
  import Ban from '@lucide/svelte/icons/ban';
  import Bot from '@lucide/svelte/icons/bot';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import CircleDollarSign from '@lucide/svelte/icons/circle-dollar-sign';
  import CircleSlash from '@lucide/svelte/icons/circle-slash';
  import Clock from '@lucide/svelte/icons/clock';
  import Funnel from '@lucide/svelte/icons/funnel';
  import Infinity_ from '@lucide/svelte/icons/infinity';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import type { GatewayTraceCaptureConfig } from '@provon/gateway/telemetry/trace-capture';
  import { untrack } from 'svelte';
  import {
    formatTraceCaptureThreshold,
    TRACE_CAPTURE_ALL_ROW,
    TRACE_CAPTURE_ERROR_CATEGORIES,
    TRACE_CAPTURE_RULE_KEYS,
    TRACE_CAPTURE_THRESHOLD_RULES,
    TRACE_CAPTURE_TOGGLE_RULES,
    traceCaptureActiveRuleCount,
    traceCaptureConfigFromDraft,
    traceCaptureDraftFromConfig,
    traceCaptureDraftMode,
    traceCaptureDraftsEqual,
    traceCaptureStatusChips,
    traceCaptureStatusSelected,
    traceCaptureSummary,
    traceCaptureThresholdOptions,
    type TraceCaptureDraft,
    type TraceCaptureIcon,
    type TraceCaptureStatusPreset,
    type TraceCaptureThresholdRule,
  } from './trace-capture-draft';

  let {
    config,
    submitting = false,
    onSave,
  }: {
    /** The persisted config. The trigger always reflects this, never the draft. */
    config: GatewayTraceCaptureConfig;
    submitting?: boolean;
    onSave: (next: GatewayTraceCaptureConfig) => Promise<boolean>;
  } = $props();

  /**
   * One icon per rule, chosen to read consistently at this size: all are single-glyph outline marks
   * of comparable ink density, so no row looks heavier than its neighbours.
   */
  const ICONS: Record<TraceCaptureIcon, typeof CircleAlert> = {
    off: CircleSlash,
    filtered: Funnel,
    all: Infinity_,
    failed: CircleAlert,
    blocked: Ban,
    recovered: RotateCcw,
    slow: Clock,
    cost: CircleDollarSign,
    tokens: CircleEqual,
    status: CircleGauge,
    category: TriangleAlert,
  };

  // Every glyph renders at exactly this size; `shrink-0` stops flex rows from squeezing one narrower
  // than the rest, which is what made the icon column look ragged.
  const GLYPH = 'size-3.5 shrink-0';

  let open = $state(false);
  // Seeded once; reset on open and re-synced after each write, so this initial read must not
  // register `config` as a dependency.
  let draft = $state<TraceCaptureDraft>(untrack(() => traceCaptureDraftFromConfig(config)));
  let categoriesOpen = $state(false);

  const summary = $derived(traceCaptureSummary(config));
  const mode = $derived(traceCaptureDraftMode(draft));
  const activeCount = $derived(traceCaptureActiveRuleCount(draft));
  const statusChips = $derived(traceCaptureStatusChips(draft));
  const statusActive = $derived(draft.statusCodes.length > 0 || draft.statusRanges.length > 0);
  const categoryCount = $derived(draft.errorCategories.length);
  const ruleTotal = TRACE_CAPTURE_RULE_KEYS.length;
  const AllIcon = ICONS[TRACE_CAPTURE_ALL_ROW.icon];

  /**
   * Applies the draft immediately. A popover can be dismissed with Escape or an outside click, so a
   * pending unsaved edit would be lost silently; writing on change keeps the trigger badge and the
   * server in agreement.
   *
   * Writes are serialized and each one resyncs only if the draft has not moved on in the meantime.
   * Clicking faster than the round-trip used to let an earlier write's resync overwrite a later
   * edit, which both reverted the panel under the cursor and dropped the newer selection.
   */
  let pending: Promise<void> = Promise.resolve();
  let revision = 0;

  async function apply() {
    revision += 1;
    const revisionAtRequest = revision;
    const requested = draft;
    pending = pending.then(async () => {
      // A newer edit has already been queued, so this one is stale before it is even sent.
      if (revisionAtRequest !== revision) return;
      if (traceCaptureDraftsEqual(requested, traceCaptureDraftFromConfig(config))) return;
      await onSave(traceCaptureConfigFromDraft(requested));
      // Resync either way: on success `config` is the newly persisted value, on failure it is still
      // the old one. Skip it if the user has since edited again — that draft is now the truth to
      // apply, and clobbering it is exactly the bug this guard exists to prevent.
      if (revisionAtRequest === revision) draft = traceCaptureDraftFromConfig(config);
    });
    await pending;
  }

  /** Selecting Everything clears the rules, since they no longer apply. */
  function toggleCaptureAll() {
    draft = draft.captureAll
      ? { ...draft, captureAll: false }
      : {
          ...traceCaptureDraftFromConfig({ mode: 'off' }),
          includeModelReviews: draft.includeModelReviews,
          captureAll: true,
        };
    void apply();
  }

  /** Editing any rule leaves Everything, which would otherwise override it. */
  function withRules(patch: Partial<TraceCaptureDraft>): TraceCaptureDraft {
    return { ...draft, captureAll: false, ...patch };
  }

  function toggleOutcome(key: (typeof TRACE_CAPTURE_TOGGLE_RULES)[number]['key']) {
    draft = withRules({ [key]: !draft[key] });
    void apply();
  }

  /** Reviewer evidence follows the retained trace; this switch can still omit it. */
  function toggleModelReviews() {
    draft = { ...draft, includeModelReviews: !draft.includeModelReviews };
    void apply();
  }

  /** Choosing a value activates the rule; choosing the active value again clears it. */
  function setThreshold(rule: TraceCaptureThresholdRule, value: number) {
    draft = withRules({ [rule.field]: draft[rule.field] === value ? null : value });
    void apply();
  }

  function toggleStatus(preset: TraceCaptureStatusPreset) {
    if (preset.code !== undefined) {
      const code = preset.code;
      draft = withRules({
        statusCodes: draft.statusCodes.includes(code)
          ? draft.statusCodes.filter((entry) => entry !== code)
          : [...draft.statusCodes, code],
      });
    } else if (preset.range) {
      const range = preset.range;
      const selected = draft.statusRanges.some(
        (entry) => entry.from === range.from && entry.to === range.to,
      );
      draft = withRules({
        statusRanges: selected
          ? draft.statusRanges.filter(
              (entry) => !(entry.from === range.from && entry.to === range.to),
            )
          : [...draft.statusRanges, { ...range }],
      });
    }
    void apply();
  }

  function toggleCategory(category: string) {
    draft = withRules({
      errorCategories: draft.errorCategories.includes(category)
        ? draft.errorCategories.filter((entry) => entry !== category)
        : [...draft.errorCategories, category],
    });
    void apply();
  }

  function clearAll() {
    draft = traceCaptureDraftFromConfig({ mode: 'off' });
    void apply();
  }

  function onOpenChange(next: boolean) {
    open = next;
    if (next) draft = traceCaptureDraftFromConfig(config);
    else categoriesOpen = false;
  }

  const ROW = 'flex items-center gap-2 py-1';
  const LABEL = 'text-caption w-[5.5rem] shrink-0 inline-flex items-center gap-1.5';
  const CHIP =
    'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-caption whitespace-nowrap transition-colors disabled:opacity-50';
  const CHIP_ON = 'border-primary/30 bg-primary/10 text-primary';
  const CHIP_OFF = 'border-transparent bg-muted text-muted-foreground hover:bg-muted/70';
</script>

<Popover.Root bind:open {onOpenChange}>
  <Popover.Trigger>
    {#snippet child({ props })}
      <!-- Fixed width: the badge cycles through `Off`, `All` and a digit, and the leading glyph
           changes with the mode, so an intrinsically sized trigger would shift the toolbar on every
           edit. `justify-start` keeps the label anchored while the badge varies. -->
      <Button {...props} variant="ghost" size="sm" class="h-7 w-31 max-sm:w-auto justify-start gap-1.5 px-2" title="Trace capture">
        {@const Icon = ICONS[summary.icon]}
        <Icon class="{GLYPH} text-muted-foreground" />
        <span class="text-label max-sm:hidden">Traces</span>
        <span
          class="ml-auto inline-flex min-w-6 items-center justify-center gap-1 rounded px-1 py-0.5 text-caption font-medium tabular-nums max-sm:hidden {summary.tone ===
          'off'
            ? 'bg-warning-muted text-warning-muted-foreground'
            : 'bg-muted text-muted-foreground'}"
        >
          {summary.badge}
        </span>
        <ChevronDown class="{GLYPH} text-muted-foreground max-sm:hidden" />
        <span class="sr-only">{summary.ariaLabel}</span>
      </Button>
    {/snippet}
  </Popover.Trigger>

  <!-- Popover.Content is a flex column with gap-4; the sections carry their own borders, so the
       inherited gap would open an unexplained band between them. -->
  <Popover.Content align="end" class="w-76 gap-0 p-0">
    <Tooltip.Provider delayDuration={200}>
      <!-- One list, one row per rule. Off / Filtered / All are readings of this selection rather
           than a separate control that could contradict it. -->
      <div class="px-2 py-1.5" role="group" aria-label="Trace capture rules">
        <div class={ROW}>
          <span class="{LABEL} {draft.captureAll ? 'text-foreground' : 'text-muted-foreground'}">
            <AllIcon class={GLYPH} />
            {TRACE_CAPTURE_ALL_ROW.label}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={draft.captureAll}
            aria-label={TRACE_CAPTURE_ALL_ROW.label}
            class="{CHIP} {draft.captureAll ? CHIP_ON : CHIP_OFF}"
            onclick={toggleCaptureAll}
          >
            {draft.captureAll ? 'Capturing all' : 'Capture all'}
          </button>
        </div>

        <div class={ROW}>
          <span class="{LABEL} {draft.includeModelReviews ? 'text-foreground' : 'text-muted-foreground'}">
            <Bot class={GLYPH} />
            Review
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={draft.includeModelReviews}
            aria-label="Model review calls"
            title="Attach model-review calls under the retained request trace"
            class="{CHIP} {draft.includeModelReviews ? CHIP_ON : CHIP_OFF}"
            onclick={toggleModelReviews}
          >
            {draft.includeModelReviews ? 'On' : 'Off'}
          </button>
        </div>

        <div class="my-1 border-t"></div>

        {#each TRACE_CAPTURE_TOGGLE_RULES as rule (rule.key)}
          {@const Icon = ICONS[rule.icon]}
          {@const on = draft[rule.key] && !draft.captureAll}
          <div class={ROW}>
            <span class="{LABEL} {on ? 'text-foreground' : 'text-muted-foreground'}">
              <Icon class={GLYPH} />
              {rule.label}
            </span>
            <Tooltip.Root>
              <Tooltip.Trigger>
                {#snippet child({ props })}
                  <button
                    {...props}
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={rule.label}
                    class="{CHIP} {on ? CHIP_ON : CHIP_OFF}"
                    onclick={() => toggleOutcome(rule.key)}
                  >
                    {#if on}
                      <Check class={GLYPH} />
                    {/if}
                    {on ? 'On' : 'Off'}
                  </button>
                {/snippet}
              </Tooltip.Trigger>
              <Tooltip.Content side="top">Capture {rule.label.toLowerCase()} requests</Tooltip.Content>
            </Tooltip.Root>
          </div>
        {/each}

        {#each TRACE_CAPTURE_THRESHOLD_RULES as rule (rule.key)}
          {@const Icon = ICONS[rule.icon]}
          {@const current = draft.captureAll ? null : draft[rule.field]}
          <div class={ROW}>
            <span class="{LABEL} {current !== null ? 'text-foreground' : 'text-muted-foreground'}">
              <Icon class={GLYPH} />
              {rule.label}
            </span>
            <div class="flex flex-wrap gap-1">
              {#each traceCaptureThresholdOptions(rule, current) as value (value)}
                {@const on = current === value}
                <button
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label="{rule.label} at least {formatTraceCaptureThreshold(rule.field, value)}"
                  class="{CHIP} {on ? CHIP_ON : CHIP_OFF}"
                  onclick={() => setThreshold(rule, value)}
                >
                  {#if on}≥{/if}{formatTraceCaptureThreshold(rule.field, value)}
                </button>
              {/each}
            </div>
          </div>
        {/each}

        <div class={ROW}>
          <span
            class="{LABEL} {statusActive && !draft.captureAll
              ? 'text-foreground'
              : 'text-muted-foreground'}"
          >
            <CircleGauge class={GLYPH} />
            Status
          </span>
          <div class="flex flex-wrap gap-1">
            {#each statusChips as preset (preset.id)}
              {@const on = !draft.captureAll && traceCaptureStatusSelected(draft, preset)}
              <button
                type="button"
                role="switch"
                aria-checked={on}
                aria-label="Status {preset.label}"
                class="{CHIP} {on ? CHIP_ON : CHIP_OFF}"
                onclick={() => toggleStatus(preset)}
              >
                {preset.label}
              </button>
            {/each}
          </div>
        </div>

        <div class={ROW}>
          <span
            class="{LABEL} {categoryCount > 0 && !draft.captureAll
              ? 'text-foreground'
              : 'text-muted-foreground'}"
          >
            <TriangleAlert class={GLYPH} />
            Error
          </span>
          <!-- Eighteen categories would dominate the panel, so they collapse behind a count. -->
          <div class="relative">
            <button
              type="button"
              aria-expanded={categoriesOpen}
              aria-label="Provider error categories"
              class="{CHIP} {categoryCount > 0 && !draft.captureAll ? CHIP_ON : CHIP_OFF}"
              onclick={() => (categoriesOpen = !categoriesOpen)}
            >
              {categoryCount > 0 && !draft.captureAll ? `${categoryCount} selected` : 'Any'}
              <ChevronDown class={GLYPH} />
            </button>
            {#if categoriesOpen}
              <!-- This is the last row, so opening downward would spill past the popover and off
                   the panel; anchor it upward from the trigger instead. -->
              <div
                class="bg-popover absolute bottom-full left-0 z-(--z-popover) mb-1 max-h-56 w-48 overflow-y-auto rounded-md border p-1 shadow-md"
              >
                {#each TRACE_CAPTURE_ERROR_CATEGORIES as category (category)}
                  {@const on = !draft.captureAll && draft.errorCategories.includes(category)}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    class="hover:bg-accent flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-caption transition-colors"
                    onclick={() => toggleCategory(category)}
                  >
                    <Check class="{GLYPH} {on ? 'text-primary' : 'opacity-0'}" />
                    <span class="font-mono">{category}</span>
                  </button>
                {/each}
              </div>
            {/if}
          </div>
        </div>
      </div>

      <div class="border-t px-2 py-1.5">
        <div class="flex items-center justify-between text-caption">
          {#if submitting}
            <span class="text-muted-foreground">Saving…</span>
          {:else if mode === 'off'}
            <span
              class="bg-warning-muted text-warning-muted-foreground inline-flex items-center gap-1.5 rounded px-1.5 py-0.5"
            >
              <TriangleAlert class={GLYPH} />
              Off — no new evidence
            </span>
          {:else if mode === 'all'}
            <span class="text-muted-foreground">Every request</span>
          {:else}
            <span class="text-muted-foreground">{activeCount} of {ruleTotal} rules</span>
          {/if}
          {#if mode === 'off'}
            <span class="text-muted-foreground">Saves automatically</span>
          {:else}
            <button
              type="button"
              class="text-muted-foreground hover:text-foreground underline-offset-2 transition-colors hover:underline disabled:opacity-50"
              onclick={clearAll}
            >
              Turn off
            </button>
          {/if}
        </div>
      </div>
    </Tooltip.Provider>
  </Popover.Content>
</Popover.Root>
