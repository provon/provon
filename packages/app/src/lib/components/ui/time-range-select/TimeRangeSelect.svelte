<script lang="ts">
  import { onMount } from 'svelte';
  import { Button } from '$lib/components/ui/button';
import { Input } from '$lib/components/ui/input';
import * as Popover from '$lib/components/ui/popover';
import { RangeCalendar } from '$lib/components/ui/range-calendar';
import { cn } from '$lib/utils';
import {
  persistTimeRangePreference,
  readTimeRangePreference,
  type TimeRangePreferenceView,
} from '$lib/preferences/time-range-preference';
import {
    clampTimeRangeValueToDuration,
    defaultTimeRange,
    encodeCustomTimeRange,
    isTimeRangeWithinDurationLimit,
    normalizeTimeRangeValue,
    parseCustomTimeRange,
    parseRelativeTimeRange,
    timeRangePresets,
    type RelativeTimeRange,
  } from '@provon/observability/time-range';
import {
    CalendarDate,
    getLocalTimeZone,
    type DateValue,
  } from '@internationalized/date';
import type { DateRange } from 'bits-ui';
import Calendar from '@lucide/svelte/icons/calendar';
import ChevronDown from '@lucide/svelte/icons/chevron-down';
import ChevronRight from '@lucide/svelte/icons/chevron-right';
import Check from '@lucide/svelte/icons/check';
import Hourglass from '@lucide/svelte/icons/hourglass';
import X from '@lucide/svelte/icons/x';

  interface TimeRangeOption {
    value: string;
    label: string;
    shortLabel?: string;
    durationMs?: number;
  }

  let {
    value = $bindable(defaultTimeRange),
    options = timeRangePresets,
    align = 'start',
    class: className,
    disabled = false,
    maxDurationMs = undefined,
    remember = undefined,
    label = 'Time range',
  }: {
    value?: string;
    options?: readonly TimeRangeOption[];
    align?: 'start' | 'center' | 'end';
    class?: string;
    disabled?: boolean;
    /** Accessible name and native tooltip for the trigger. */
    label?: string;
    /**
     * Largest selectable window in milliseconds. Longer presets are disabled
     * and custom/relative ranges beyond it are rejected or clamped. Omit or
     * pass `null` for no constraint (the default); the Traces view passes
     * the active organization's data-retention window.
     */
    maxDurationMs?: number | null;
    /**
     * When provided, the picker remembers the user's last committed window for
     * this view in `localStorage` and restores it on mount; omit for a fully
     * controlled picker (entity-derived ranges). An explicit
     * URL range wins over the stored window, and absolute custom intervals are
     * never persisted.
     */
    remember?: {
      projectId: string;
      view: TimeRangePreferenceView;
      urlHasExplicitRange?: boolean;
    };
  } = $props();

  let open = $state(false);
  let datePickerOpen = $state(false);
  let draftRange = $state<DateRange>({ start: undefined, end: undefined });
  let draftStartDateInput = $state('');
  let draftEndDateInput = $state('');
  let draftStartTimeInput = $state('00:00:00');
  let draftEndTimeInput = $state('23:59:59');
  let relativeInput = $state('');
  let relativeError = $state<string | null>(null);
  let customRangeError = $state<string | null>(null);

  const triggerFormatter = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  const customBounds = $derived(parseCustomTimeRange(value));
  const isCustom = $derived(customBounds !== null);
  const exactOption = $derived(options.find((option) => option.value === value));
  const normalizedPresetValue = $derived(
    exactOption ? exactOption.value : normalizeTimeRangeValue(value, defaultTimeRange),
  );
  const selectedOption = $derived(
    options.find((option) => option.value === normalizedPresetValue),
  );
  const relativeRange = $derived(parseRelativeTimeRange(value));
  const contentClass = 'w-72';

  const DAY_IN_MS = 24 * 60 * 60 * 1000;

  // No constraint unless the caller supplies a maximum window; null/undefined
  // leaves every range selectable.
  const retentionLimitMs = $derived(maxDurationMs ?? null);
  const retentionLimitLabel = $derived(
    retentionLimitMs == null
      ? null
      : formatDurationDays(Math.round(retentionLimitMs / DAY_IN_MS)),
  );

  function formatDurationDays(days: number): string {
    return `${days} ${days === 1 ? 'day' : 'days'}`;
  }

  // Presets beyond the limit are omitted entirely (not shown as disabled); the
  // relative input, custom calendar, Apply validation and clamp effect still
  // enforce the bound so it cannot be bypassed.
  const selectableOptions = $derived(
    options.filter(
      (option) =>
        retentionLimitMs == null ||
        option.durationMs == null ||
        option.durationMs <= retentionLimitMs,
    ),
  );

  const triggerLabel = $derived.by(() => {
    if (customBounds) {
      return `${triggerFormatter.format(customBounds.startMs)} – ${triggerFormatter.format(customBounds.endMs)}`;
    }
    if (selectedOption) return selectedOption.label;
    if (relativeRange) return formatRelativeRangeLabel(relativeRange);
    return value;
  });
  function currentCalendarDate(): CalendarDate {
    const now = new Date();
    return new CalendarDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
  }

  const today = $derived(currentCalendarDate());
  const draftStartDateInvalid = $derived(
    draftStartDateInput.trim() !== '' && parseDateInput(draftStartDateInput) === null,
  );
  const draftEndDateInvalid = $derived(
    draftEndDateInput.trim() !== '' && parseDateInput(draftEndDateInput) === null,
  );
  const canApplyCustomRange = $derived(
    parseDateInput(draftStartDateInput) !== null && parseDateInput(draftEndDateInput) !== null,
  );

  function startOfLocalDay(ms: number): number {
    const date = new Date(ms);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }

  // Custom ranges are chosen on a day-granularity calendar, so floor the
  // retention boundary to local midnight: the earliest day the calendar shows
  // is fully selectable, and Apply + clamping use that same boundary. This
  // avoids a "selectable day rejected because its time is a few minutes early"
  // edge case. null = no floor (unrestricted).
  const customRangeFloorMs = $derived(
    retentionLimitMs == null ? null : startOfLocalDay(Date.now() - retentionLimitMs),
  );

  // Earliest selectable day under the retention window (undefined = no floor).
  const calendarMinDate = $derived(
    customRangeFloorMs == null ? undefined : msToDateValue(customRangeFloorMs),
  );

  function pad2(value: number): string {
    return String(value).padStart(2, '0');
  }

  function msToDateValue(ms: number): CalendarDate {
    const date = new Date(ms);
    return new CalendarDate(date.getFullYear(), date.getMonth() + 1, date.getDate());
  }

  function formatDateInput(date: DateValue): string {
    return `${date.year}/${pad2(date.month)}/${pad2(date.day)}`;
  }

  function parseDateInput(input: string): CalendarDate | null {
    const match = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(input.trim());
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new CalendarDate(year, month, day);
    // The CalendarDate constructor clamps out-of-range months/days instead of
    // rejecting them, so verify the round trip to reject e.g. 2026/02/30.
    if (date.year !== year || date.month !== month || date.day !== day) return null;
    return date;
  }

  function formatTimeInput(ms: number): string {
    const date = new Date(ms);
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
  }

  function formatRelativeRangeLabel(range: RelativeTimeRange): string {
    const unitLabel = range.unit === 'm' ? 'minute' : range.unit === 'h' ? 'hour' : 'day';
    return `Last ${range.amount} ${unitLabel}${range.amount === 1 ? '' : 's'}`;
  }

  function setDraftFromMs(startMs: number, endMs: number) {
    const start = msToDateValue(startMs);
    const end = msToDateValue(endMs);
    draftRange = { start, end };
    draftStartDateInput = formatDateInput(start);
    draftEndDateInput = formatDateInput(end);
    draftStartTimeInput = formatTimeInput(startMs);
    draftEndTimeInput = formatTimeInput(endMs);
  }

  function syncDraftFromValue() {
    if (customBounds) {
      setDraftFromMs(customBounds.startMs, customBounds.endMs);
      return;
    }

    if (typeof selectedOption?.durationMs === 'number') {
      const endMs = Date.now();
      setDraftFromMs(endMs - selectedOption.durationMs, endMs);
      return;
    }

    if (relativeRange) {
      const endMs = Date.now();
      setDraftFromMs(endMs - relativeRange.durationMs, endMs);
      return;
    }

    draftRange = { start: undefined, end: undefined };
    draftStartDateInput = '';
    draftEndDateInput = '';
    draftStartTimeInput = '00:00:00';
    draftEndTimeInput = '23:59:59';
  }

  // Persist only windows the user commits (a preset, a relative entry, or a
  // custom interval). The helper ignores absolute custom windows; relative
  // windows are clamped to the retention ceiling first.
  function persistSelection(next: string) {
    if (!remember) return;
    const effective = clampTimeRangeValueToDuration(next, maxDurationMs ?? null);
    persistTimeRangePreference(
      {
        projectId: remember.projectId,
        view: remember.view,
      },
      effective,
    );
  }

  // Restore the stored window after mount. The first effect flush (the SSR
  // loader's data) has already run by the time this rAF fires, so setting the
  // bound value re-triggers the page's data load with the remembered window
  // rather than leaving the picker and the loaded data out of sync. An explicit
  // URL range always wins; an equal stored window is a no-op (this also covers
  // views that seed the value from the preference during setup).
  onMount(() => {
    if (!remember || remember.urlHasExplicitRange) return;
    const frame = requestAnimationFrame(() => {
      const stored = readTimeRangePreference(
        {
          projectId: remember.projectId,
          view: remember.view,
        },
        maxDurationMs,
      );
      if (stored && stored !== value) value = stored;
    });
    return () => cancelAnimationFrame(frame);
  });

  function selectPreset(next: string) {
    value = next;
    open = false;
    persistSelection(next);
  }

  function normalizeRelativeInput(input: string): string | null {
    const normalized = input.trim().toLowerCase().replace(/\s+/g, '');
    if (!normalized) return null;
    const directMatch = options.find((option) =>
      option.value.toLowerCase() === normalized ||
      option.shortLabel?.toLowerCase() === normalized
    );
    if (directMatch) return directMatch.value;
    return parseRelativeTimeRange(normalized)?.value ?? null;
  }

  function applyRelativeInput() {
    const next = normalizeRelativeInput(relativeInput);
    if (!next) {
      relativeError = 'Use a relative range, e.g. 6h, 1d, or 66d.';
      return;
    }
    if (!isTimeRangeWithinDurationLimit(next, retentionLimitMs)) {
      relativeError = retentionLimitLabel
        ? `Only the last ${retentionLimitLabel} of data are available.`
        : 'That range exceeds the available data window.';
      return;
    }
    selectPreset(next);
  }

  function toggleCalendar() {
    if (datePickerOpen) {
      datePickerOpen = false;
      return;
    }

    syncDraftFromValue();
    datePickerOpen = true;
    relativeError = null;
    customRangeError = null;
  }

  function clearDraftStart() {
    draftRange = { start: undefined, end: draftRange.end };
    draftStartDateInput = '';
    customRangeError = null;
  }

  function clearDraftEnd() {
    draftRange = { start: draftRange.start, end: undefined };
    draftEndDateInput = '';
    customRangeError = null;
  }

  function syncDraftDatesFromRange(range: DateRange) {
    draftStartDateInput = range.start ? formatDateInput(range.start) : '';
    draftEndDateInput = range.end ? formatDateInput(range.end) : '';
    customRangeError = null;
  }

  function updateDraftStartDate(next: string) {
    draftStartDateInput = next;
    customRangeError = null;
    draftRange = { start: parseDateInput(next) ?? undefined, end: draftRange.end };
  }

  function updateDraftEndDate(next: string) {
    draftEndDateInput = next;
    customRangeError = null;
    draftRange = { start: draftRange.start, end: parseDateInput(next) ?? undefined };
  }

  function parseTimeInput(
    input: string,
    fallback: { hours: number; minutes: number; seconds: number },
  ): { hours: number; minutes: number; seconds: number } | null {
    const trimmed = input.trim();
    if (!trimmed) return fallback;

    const match = /^(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?$/.exec(trimmed);
    if (!match) return null;

    const hours = Number(match[1]);
    const minutes = match[2] ? Number(match[2]) : 0;
    const seconds = match[3] ? Number(match[3]) : 0;
    if (
      !Number.isInteger(hours) ||
      !Number.isInteger(minutes) ||
      !Number.isInteger(seconds) ||
      hours < 0 ||
      hours > 23 ||
      minutes < 0 ||
      minutes > 59 ||
      seconds < 0 ||
      seconds > 59
    ) {
      return null;
    }
    return { hours, minutes, seconds };
  }

  function dateTimeMs(
    date: DateValue,
    timeInput: string,
    fallback: { hours: number; minutes: number; seconds: number; milliseconds: number },
  ): number | null {
    const parsed = parseTimeInput(timeInput, fallback);
    if (!parsed) return null;

    return date
      .toDate(getLocalTimeZone())
      .setHours(parsed.hours, parsed.minutes, parsed.seconds, fallback.milliseconds);
  }

  function applyCustomRange() {
    if (!draftStartDateInput.trim() || !draftEndDateInput.trim()) {
      customRangeError = 'Select start and end dates.';
      return;
    }
    const startDate = parseDateInput(draftStartDateInput);
    const endDate = parseDateInput(draftEndDateInput);
    if (!startDate || !endDate) {
      customRangeError = 'Use dates as YYYY/MM/DD.';
      return;
    }

    const startMs = dateTimeMs(startDate, draftStartTimeInput, {
      hours: 0,
      minutes: 0,
      seconds: 0,
      milliseconds: 0,
    });
    const endMs = dateTimeMs(endDate, draftEndTimeInput, {
      hours: 23,
      minutes: 59,
      seconds: 59,
      milliseconds: 999,
    });
    if (startMs === null || endMs === null) {
      customRangeError = 'Use time as HH:mm or HH:mm:ss.';
      return;
    }
    if (endDate.compare(currentCalendarDate()) > 0) {
      customRangeError = 'End date cannot be in the future.';
      return;
    }
    if (startMs > endMs) {
      customRangeError = 'Start time must be before end time.';
      return;
    }
    if (customRangeFloorMs != null && startMs < customRangeFloorMs) {
      customRangeError = retentionLimitLabel
        ? `Choose a start within the last ${retentionLimitLabel} of data.`
        : 'The range starts before the available data window.';
      return;
    }

    value = encodeCustomTimeRange(startMs, endMs);
    customRangeError = null;
    datePickerOpen = false;
    open = false;
    persistSelection(value);
  }

  $effect(() => {
    if (open) {
      datePickerOpen = false;
      relativeInput = '';
      relativeError = null;
      customRangeError = null;
      syncDraftFromValue();
    }
  });

  // Clamp a value that exceeds the retention window (e.g. URL ?range=30d on a
  // Free workspace) so the trigger, query, and stats all use available data.
  $effect(() => {
    const floor = customRangeFloorMs;
    if (floor == null) return;
    // Custom calendar ranges honor the day-floored boundary (the earliest
    // selectable day stays valid at any time); presets and relative ranges
    // clamp to the exact duration window.
    const custom = parseCustomTimeRange(value);
    if (custom) {
      if (custom.startMs < floor) {
        value = encodeCustomTimeRange(floor, custom.endMs);
      }
      return;
    }
    const clamped = clampTimeRangeValueToDuration(value, retentionLimitMs);
    if (clamped !== value) value = clamped;
  });
</script>

<Popover.Root bind:open>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="ghost"
        size="sm"
        {disabled}
        class={cn(
          'h-8 w-auto shrink-0 justify-start gap-1.5 rounded-md px-2 text-label font-medium text-muted-foreground hover:bg-foreground/5 hover:text-foreground',
          className,
        )}
        aria-label={label}
        title={label}
      >
        <span class="flex min-w-0 items-center gap-1.5">
          <Calendar class="size-3.5 shrink-0" />
          <span class="max-w-[11rem] truncate">{triggerLabel}</span>
        </span>
        <ChevronDown class="size-3.5 shrink-0 opacity-50" />
      </Button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content
    {align}
    sideOffset={6}
    class={cn(
      contentClass,
      'flex max-h-[calc(100vh_-_4rem)] flex-col max-w-[calc(100vw_-_2rem)] overflow-hidden rounded-2xl p-0 shadow-overlay ring-0',
    )}
  >
    <div class="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <div class={cn('flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden', datePickerOpen ? 'hidden' : 'flex')}>
        <div class="shrink-0 border-b border-border p-1.5">
          <form
            class={cn(
              'flex h-8 items-center gap-2 rounded-md border border-border bg-muted/30 px-2.5 transition-colors focus-within:border-ring focus-within:bg-background focus-within:ring-2 focus-within:ring-ring/20',
              relativeError && 'border-destructive focus-within:border-destructive focus-within:ring-destructive/20',
            )}
            onsubmit={(event) => {
              event.preventDefault();
              applyRelativeInput();
            }}
          >
            <Hourglass class="size-4 shrink-0 text-muted-foreground" />
            <Input
              bind:value={relativeInput}
              aria-label="Relative time"
              aria-invalid={relativeError ? 'true' : undefined}
              autocomplete="off"
              placeholder="Relative time (Ex: 6h, 1d)"
              spellcheck={false}
              class="h-full min-w-0 flex-1 border-0 bg-transparent px-0 py-0 text-body font-medium shadow-none placeholder:text-muted-foreground focus-visible:border-transparent focus-visible:ring-0 md:text-body"
              oninput={() => {
                relativeError = null;
              }}
            />
          </form>
          {#if relativeError}
            <p class="mt-1.5 px-1 text-caption text-destructive">{relativeError}</p>
          {/if}
        </div>

        <div class="max-h-[22.5rem] min-h-0 flex-1 overflow-y-auto p-1">
          {#each selectableOptions as option (option.value)}
            {@const active = !isCustom && option.value === normalizedPresetValue}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onclick={() => selectPreset(option.value)}
              class={cn(
                'h-8 w-full justify-start gap-2 rounded-md px-3 text-body font-medium shadow-none',
                active
                  ? 'bg-sidebar-accent text-foreground hover:bg-sidebar-accent hover:text-foreground'
                  : 'text-foreground hover:bg-sidebar-accent hover:text-foreground',
              )}
            >
              <span class="min-w-0 flex-1 truncate text-left">{option.label}</span>
              <span class="shrink-0 text-body font-medium text-muted-foreground">{option.shortLabel ?? option.value}</span>
              {#if active}
                <Check class="ml-auto size-3.5 shrink-0 text-muted-foreground" />
              {/if}
            </Button>
          {/each}
        </div>

        <div class="shrink-0 border-t border-border p-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onclick={toggleCalendar}
            aria-expanded={datePickerOpen}
            class={cn(
              'h-8 w-full justify-start rounded-md px-3 text-body font-medium text-foreground shadow-none hover:bg-sidebar-accent hover:text-foreground',
              datePickerOpen && 'bg-sidebar-accent hover:bg-sidebar-accent',
            )}
          >
            <Calendar class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate text-left">Choose dates</span>
            <ChevronRight class={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', datePickerOpen && 'rotate-90')} />
          </Button>
        </div>
      </div>

      {#if datePickerOpen}
        <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
          <div class="min-h-0 flex-1 overflow-y-auto">
            <RangeCalendar
            bind:value={draftRange}
            onValueChange={syncDraftDatesFromRange}
            minValue={calendarMinDate}
            maxValue={today}
            numberOfMonths={1}
            class="w-full bg-transparent px-3 pb-1 pt-3 [--cell-radius:var(--radius-md)] [--cell-size:2rem] [&_[data-range-calendar-grid]]:mt-3 [&_[data-range-calendar-grid]]:gap-0.5 [&_[data-range-calendar-grid-row]]:mt-1 [&_[data-range-calendar-header]]:h-8 [&_[data-range-calendar-header]]:justify-center [&_[data-range-calendar-heading]]:px-8 [&_[data-range-calendar-heading]]:text-center [&_[data-range-calendar-heading]]:text-subhead [&_[data-range-calendar-heading]]:font-medium [&_[data-range-calendar-head-cell]]:text-label [&_[data-range-calendar-nav]]:gap-0.5 [&_[data-range-calendar-next-button]]:size-7 [&_[data-range-calendar-prev-button]]:size-7 [&_[data-range-end]:hover]:text-primary-foreground [&_[data-range-start]:hover]:text-primary-foreground [&_[data-selected]:not([data-range-middle]):hover]:text-primary-foreground"
          />
          </div>
          <div class="shrink-0 space-y-3 px-3 pb-3 pt-1">
            <div class="space-y-1.5">
              <div class="flex h-5 items-center justify-between gap-3">
                <span class="text-body font-medium text-foreground">Start time</span>
                {#if draftRange.start}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    class="size-5 rounded-md text-muted-foreground shadow-none hover:bg-sidebar-accent hover:text-foreground"
                    onclick={clearDraftStart}
                    aria-label="Clear start date"
                  >
                    <X class="size-3" />
                  </Button>
                {/if}
              </div>
              <div class="grid min-w-0 grid-cols-[minmax(0,1fr)_5.25rem] gap-1.5">
                <Input
                  bind:value={draftStartDateInput}
                  aria-label="Start date"
                  aria-invalid={customRangeError || draftStartDateInvalid ? 'true' : undefined}
                  autocomplete="off"
                  placeholder="YYYY/MM/DD"
                  class="h-8 rounded-md border-border bg-background text-body font-medium shadow-none md:text-body"
                  oninput={(event) => updateDraftStartDate(event.currentTarget.value)}
                />
                <Input
                  bind:value={draftStartTimeInput}
                  aria-label="Start time"
                  aria-invalid={customRangeError ? 'true' : undefined}
                  autocomplete="off"
                  disabled={!draftRange.start}
                  placeholder="00:00:00"
                  class="h-8 rounded-md border-border bg-background px-2 text-body font-medium shadow-none md:text-body"
                  oninput={() => {
                    customRangeError = null;
                  }}
                />
              </div>
            </div>

            <div class="space-y-1.5">
              <div class="flex h-5 items-center justify-between gap-3">
                <span class="text-body font-medium text-foreground">End time</span>
                {#if draftRange.end}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    class="size-5 rounded-md text-muted-foreground shadow-none hover:bg-sidebar-accent hover:text-foreground"
                    onclick={clearDraftEnd}
                    aria-label="Clear end date"
                  >
                    <X class="size-3" />
                  </Button>
                {/if}
              </div>
              <div class="grid min-w-0 grid-cols-[minmax(0,1fr)_5.25rem] gap-1.5">
                <Input
                  bind:value={draftEndDateInput}
                  aria-label="End date"
                  aria-invalid={customRangeError || draftEndDateInvalid ? 'true' : undefined}
                  autocomplete="off"
                  placeholder="YYYY/MM/DD"
                  class="h-8 rounded-md border-border bg-background text-body font-medium shadow-none md:text-body"
                  oninput={(event) => updateDraftEndDate(event.currentTarget.value)}
                />
                <Input
                  bind:value={draftEndTimeInput}
                  aria-label="End time"
                  aria-invalid={customRangeError ? 'true' : undefined}
                  autocomplete="off"
                  disabled={!draftRange.end}
                  placeholder="23:59:59"
                  class="h-8 rounded-md border-border bg-background px-2 text-body font-medium shadow-none md:text-body"
                  oninput={() => {
                    customRangeError = null;
                  }}
                />
              </div>
            </div>
            {#if customRangeError}
              <p class="text-caption text-destructive">{customRangeError}</p>
            {/if}
          </div>

          <div class="mt-auto flex h-10 shrink-0 items-center justify-end gap-2 border-t border-border p-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              class="h-8 rounded-md px-3 text-body font-medium shadow-none hover:bg-sidebar-accent"
              onclick={() => (datePickerOpen = false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              class="h-8 rounded-md px-3 text-body font-medium shadow-none"
              disabled={!canApplyCustomRange}
              onclick={applyCustomRange}
            >
              Apply
            </Button>
          </div>
        </div>
      {/if}
    </div>
  </Popover.Content>
</Popover.Root>
