import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import type { GatewayTraceCaptureConfig } from '@provon/gateway/telemetry/trace-capture';

vi.mock('$app/navigation', () => ({
  replaceState: vi.fn(),
  goto: vi.fn(),
  invalidate: vi.fn(),
  invalidateAll: vi.fn(),
}));

import TraceCaptureControl from './TraceCaptureControl.svelte';
import { TRACE_CAPTURE_RULE_KEYS } from './trace-capture-draft';

const COMPONENT_PATH = resolve(__dirname, 'TraceCaptureControl.svelte');
const PAGE_PATH = resolve(__dirname, 'ProvidersInventoryPage.svelte');
const source = readFileSync(COMPONENT_PATH, 'utf8');

function renderTrigger(config: GatewayTraceCaptureConfig): string {
  return render(TraceCaptureControl as never, {
    props: { config, onSave: async () => true },
  }).body;
}

describe('TraceCaptureControl trigger', () => {
  it('reports the saved mode, not a draft, so the badge cannot contradict the Gateway', () => {
    expect(source).toContain('const summary = $derived(traceCaptureSummary(config));');
    expect(source).toContain('{summary.badge}');
    expect(source).not.toContain('traceCaptureSummary(draft');
  });

  it('renders the persisted mode, using a bare count once filtered', () => {
    expect(renderTrigger({ mode: 'off' })).toContain('Off');
    expect(renderTrigger({ mode: 'all' })).toContain('All');
    expect(
      renderTrigger({
        mode: 'filtered',
        filters: [{ type: 'failed_response' }, { type: 'blocked_request' }],
      }),
    ).toMatch(/2<\/span>/);
  });

  it('keeps a full accessible description even though the visible label is terse', () => {
    expect(renderTrigger({ mode: 'off' })).toContain('Request traces: off');
    expect(renderTrigger({ mode: 'filtered', filters: [{ type: 'failed_response' }] })).toContain(
      'filtered, 1 rule',
    );
  });

  it('signals that it opens a popover', () => {
    expect(renderTrigger({ mode: 'all' })).toContain('aria-expanded="false"');
  });
});

describe('TraceCaptureControl popover', () => {
  it('uses a popover, keeping the control lightweight', () => {
    expect(source).toContain("import * as Popover from '$lib/components/ui/popover'");
    expect(source).not.toContain('components/ui/sheet');
  });

  it('applies changes immediately instead of hosting a submit inside a transient layer', () => {
    // A popover can be dismissed by Escape or an outside click, so nothing may stay pending.
    expect(source).not.toMatch(/>\s*Save\s*</);
    expect(source).toContain('Saves automatically');
    expect(source).toContain('void apply();');
  });

  it('skips redundant writes but still writes on real change', () => {
    expect(source).toContain(
      'if (traceCaptureDraftsEqual(requested, traceCaptureDraftFromConfig(config))) return;',
    );
  });

  it('resyncs the draft from the saved config after every write attempt', () => {
    // On success `config` is the newly persisted value; on failure it is still the old one. Either
    // way the panel must not keep showing an edit that is not on the server.
    const apply = source.slice(
      source.indexOf('async function apply()'),
      source.indexOf('function toggleCaptureAll'),
    );
    expect(apply).toContain('await onSave(traceCaptureConfigFromDraft(requested));');
    expect(apply).toContain('draft = traceCaptureDraftFromConfig(config);');
  });

  it('re-seeds the draft from the saved config each time it opens', () => {
    const handler = source.slice(source.indexOf('function onOpenChange'));
    expect(handler).toContain('if (next) draft = traceCaptureDraftFromConfig(config);');
  });

  it('serializes writes and skips a stale resync, so fast clicks are not lost', () => {
    // Each click resyncs the draft from `config`. Without ordering, an earlier write's resync landed
    // after a later edit and reverted it — the panel appeared to refresh and the newer selection was
    // silently dropped.
    expect(source).toContain('let pending: Promise<void> = Promise.resolve();');
    expect(source).toContain('let revision = 0;');
    expect(source).toContain('const revisionAtRequest = revision;');
    expect(source).toContain('pending = pending.then(');
    // Both guards matter: one drops a superseded request, the other protects the newer draft.
    expect(source).toContain('if (revisionAtRequest !== revision) return;');
    expect(source).toContain(
      'if (revisionAtRequest === revision) draft = traceCaptureDraftFromConfig(config);',
    );
    // The applied value must be the draft captured at request time, not whatever it is later.
    expect(source).toContain('const requested = draft;');
    expect(source).toContain('traceCaptureConfigFromDraft(requested)');
  });

  it('keeps the rules clickable while a write is in flight', () => {
    // Gating 8 controls on the in-flight flag made the whole panel flicker to disabled on every
    // click and swallowed rapid selections; queuing removes the need for it.
    expect(source).not.toContain('disabled={submitting}');
    // The flag still drives the status line, which is its legitimate use.
    expect(source).toContain('{#if submitting}');
  });

  it('states the consequence of the current selection without a paragraph of copy', () => {
    expect(source).toContain('Off — no new evidence');
    expect(source).toContain('Every request');
    expect(source).toContain('of {ruleTotal} rules');
  });
});

describe('no mode tabs', () => {
  // Off / Filtered / All are readings of the selection, so a separate tab strip could disagree with
  // the rules under it, and cost a click before any rule could be touched.
  it('renders no segmented mode control', () => {
    expect(source).not.toContain('components/ui/segmented');
    expect(source).not.toContain('Segmented');
    expect(source).not.toContain('Trace capture mode');
  });

  it('folds Everything into the same list as the rules', () => {
    expect(source).toContain('TRACE_CAPTURE_ALL_ROW');
    expect(source).toContain('toggleCaptureAll');
  });

  it('derives the mode rather than storing it', () => {
    expect(source).toContain('traceCaptureDraftMode(draft)');
    expect(source).not.toContain('draft.mode');
    expect(source).not.toContain("mode as TraceCaptureDraft['mode']");
  });

  it('keeps Everything and the individual rules mutually exclusive', () => {
    // Editing a rule must leave Everything, which would otherwise override it.
    expect(source).toContain('function withRules');
    expect(source).toContain('captureAll: false, ...patch');
    for (const fn of ['toggleOutcome', 'setThreshold', 'toggleStatus', 'toggleCategory']) {
      const body = source.slice(source.indexOf(`function ${fn}`));
      expect(body.slice(0, body.indexOf('void apply();'))).toContain('withRules');
    }
  });

  it('offers turning capture off as an action, not a tab', () => {
    expect(source).toContain('function clearAll');
    expect(source).toContain('Turn off');
  });
});

describe('one row per rule', () => {
  // The chip row and the input row used to represent the same rule twice, which let a chip claim a
  // rule was on while its row was blank. Each rule now renders once, with its value inline.
  it('no longer renders a separate parameter row keyed off a chip toggle', () => {
    expect(source).not.toContain('conditions[');
    expect(source).not.toContain('draft.conditions');
    expect(source).not.toMatch(/≥\s*<\/span>/);
  });

  it('gives every rule its own row, including the three outcome rules', () => {
    // Failed / Blocked / Recovered used to share one wrapping row, which made them read as one
    // setting and misaligned them with every other rule.
    expect(source).toContain('{#each TRACE_CAPTURE_TOGGLE_RULES as rule (rule.key)}');
    expect(source).toContain('{rule.label}');
    expect(source).not.toContain('>Outcome<');
  });

  it('accounts for every rule key in the panel', () => {
    expect(TRACE_CAPTURE_RULE_KEYS.length).toBe(8);
    expect(source).toContain('TRACE_CAPTURE_RULE_KEYS.length');
  });

  it('renders each threshold rule with its own value chips', () => {
    expect(source).toContain('{#each TRACE_CAPTURE_THRESHOLD_RULES as rule (rule.key)}');
    expect(source).toContain('traceCaptureThresholdOptions(rule, current)');
    expect(source).toContain('formatTraceCaptureThreshold(rule.field, value)');
  });
});

describe('selection replaces free text', () => {
  // Typed thresholds and comma-separated code lists were the only source of invalid input; picking
  // from bounded options removes that failure mode entirely.
  it('renders no text or number inputs', () => {
    expect(source).not.toContain("from '$lib/components/ui/input'");
    expect(source).not.toContain('type="number"');
    expect(source).not.toContain('type="text"');
    expect(source).not.toContain('onblur');
  });

  it('drops the input-parsing error state along with the inputs', () => {
    expect(source).not.toContain('aria-invalid');
    expect(source).not.toContain('errors.');
    expect(source).not.toContain('86,400,000');
  });

  it('names every control after its rule, since the visible text repeats across rows', () => {
    // Three outcome switches all read "On"/"Off", and "10s" appears under Slow while "$1" appears
    // under Costly — without a label each would be announced identically.
    expect(source).toContain('aria-label={rule.label}');
    expect(source).toContain(
      'aria-label="{rule.label} at least {formatTraceCaptureThreshold(rule.field, value)}"',
    );
    expect(source).toContain('aria-label="Status {preset.label}"');
    expect(source).toContain('aria-label="Provider error categories"');
    expect(source).toContain('aria-label={TRACE_CAPTURE_ALL_ROW.label}');
  });

  it('gives every value control a checked state', () => {
    expect(source).toContain('role="switch"');
    expect(source).toContain('role="radio"');
    expect(source).toContain('aria-checked={on}');
  });

  it('collapses the long category list behind a count instead of a text field', () => {
    expect(source).toContain('TRACE_CAPTURE_ERROR_CATEGORIES');
    expect(source).toContain('selected');
    expect(source).toContain('aria-expanded={categoriesOpen}');
  });
});

describe('providers page integration', () => {
  const page = readFileSync(PAGE_PATH, 'utf8');

  it('renders the extracted control instead of inline popover markup', () => {
    expect(page).toContain('<TraceCaptureControl');
    expect(page).not.toContain('components/ui/popover');
    expect(page).not.toContain('traceCaptureModeLabel');
  });

  it('passes the persisted config through, not local draft state', () => {
    expect(page).toContain('config={savedTraceCapture}');
    expect(page).toContain('observability?.traceCapture');
  });

  it('adopts the saved state from the write response, so normalization still reaches the badge', () => {
    const handler = page.slice(
      page.indexOf('async function handleUpdateTraceCapture'),
      page.indexOf('async function handleToggleGatewayStatus'),
    );
    // The POST returns the persisted record, so the trigger reflects what the server stored rather
    // than the requested value.
    expect(handler).toContain('const record = await updateGatewayObservability(');
    expect(handler).toContain(
      'confirmedTraceCapture =\n        gatewayConfig(record).observability?.traceCapture',
    );
    // Auto-applied edits stay quiet on success; only failures interrupt.
    expect(handler).not.toContain('toast.success');
    expect(handler).toContain('toast.error');
    expect(handler).toContain('return false;');
  });

  it('does not refetch the whole page on every edit', () => {
    // `invalidateAll()` re-ran every loader and rebuilt the page, which flashed the open popover.
    const handler = page.slice(
      page.indexOf('async function handleUpdateTraceCapture'),
      page.indexOf('async function handleToggleGatewayStatus'),
    );
    expect(handler).not.toContain('invalidateAll');
  });

  it('lets a fresh page load override the locally confirmed value', () => {
    // Otherwise a stale local value would shadow whatever the next load brings in.
    expect(page).toContain('let lastLoadedGatewaySettings');
    expect(page).toContain('confirmedTraceCapture = null;');
    expect(page).toContain('confirmedTraceCapture ??');
  });

  it('no longer holds per-filter draft state on the page', () => {
    expect(page).not.toContain('traceCaptureFailed');
    expect(page).not.toContain('traceStatusCodes');
    expect(page).not.toContain('syncTraceCaptureDraft');
  });
});
