import { describe, expect, it } from 'vitest';
import {
  formatTraceCaptureStatus,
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
  traceCaptureRuleActive,
  traceCaptureStatusChips,
  traceCaptureStatusSelected,
  traceCaptureSummary,
  traceCaptureThresholdOptions,
  type TraceCaptureDraft,
} from './trace-capture-draft';

/** An empty `filtered` draft: every rule holds no value, so every rule is off. */
function emptyDraft(overrides: Partial<TraceCaptureDraft> = {}): TraceCaptureDraft {
  return {
    captureAll: false,
    includeModelReviews: true,
    failedResponse: false,
    blockedRequest: false,
    recoveredRequest: false,
    durationMs: null,
    costUsd: null,
    tokens: null,
    statusCodes: [],
    statusRanges: [],
    errorCategories: [],
    ...overrides,
  };
}

describe('mode is derived from the selection', () => {
  // Off / Filtered / All are three readings of one selection, not a separate axis, so a mode
  // control cannot contradict the rules beneath it.
  it('reads an empty selection as off', () => {
    expect(traceCaptureDraftMode(emptyDraft())).toBe('off');
  });

  it('reads any active rule as filtered', () => {
    expect(traceCaptureDraftMode(emptyDraft({ failedResponse: true }))).toBe('filtered');
    expect(traceCaptureDraftMode(emptyDraft({ durationMs: 1_000 }))).toBe('filtered');
    expect(traceCaptureDraftMode(emptyDraft({ statusCodes: [429] }))).toBe('filtered');
  });

  it('reads captureAll as all, and lets it win over leftover rules', () => {
    expect(traceCaptureDraftMode(emptyDraft({ captureAll: true }))).toBe('all');
    // Belt and braces: even if a rule survived alongside it, the reading stays unambiguous.
    expect(traceCaptureDraftMode(emptyDraft({ captureAll: true, failedResponse: true }))).toBe(
      'all',
    );
  });

  it('maps each reading onto the matching config', () => {
    expect(traceCaptureConfigFromDraft(emptyDraft())).toEqual({ mode: 'off' });
    expect(traceCaptureConfigFromDraft(emptyDraft({ captureAll: true }))).toEqual({ mode: 'all' });
    expect(traceCaptureConfigFromDraft(emptyDraft({ failedResponse: true }))).toEqual({
      mode: 'filtered',
      filters: [{ type: 'failed_response' }],
    });
  });

  it('never emits filtered with no filters, which the server would rewrite', () => {
    // An empty rule set means off; sending `filtered` with none would come back as three defaults.
    const config = traceCaptureConfigFromDraft(emptyDraft());
    expect(config.mode).toBe('off');
    expect(config.filters ?? []).toEqual([]);
  });

  it('offers a single Everything row rather than a mode list', () => {
    expect(TRACE_CAPTURE_ALL_ROW.label).toBe('Everything');
    expect(TRACE_CAPTURE_ALL_ROW.icon).toBe('all');
  });
});

describe('traceCaptureDraftFromConfig', () => {
  it('seeds off as an empty selection, so no rule appears to be in force', () => {
    const draft = traceCaptureDraftFromConfig({ mode: 'off' });
    expect(traceCaptureActiveRuleCount(draft)).toBe(0);
    expect(draft.captureAll).toBe(false);
    expect(traceCaptureDraftMode(draft)).toBe('off');
  });

  it('seeds all as the Everything row alone', () => {
    const draft = traceCaptureDraftFromConfig({ mode: 'all' });
    expect(draft.captureAll).toBe(true);
    expect(traceCaptureActiveRuleCount(draft)).toBe(0);
  });

  it('reads thresholds, status codes, ranges and categories out of a saved config', () => {
    const draft = traceCaptureDraftFromConfig({
      mode: 'filtered',
      filters: [
        { type: 'duration_ms', op: 'gte', value: 3_000 },
        { type: 'cost_usd', op: 'gte', value: 0.1 },
        { type: 'tokens', op: 'gte', value: 10_000 },
        { type: 'status_code', codes: [429], ranges: [{ from: 500, to: 599 }] },
        { type: 'provider_error_category', categories: ['rate_limited'] },
      ],
    });

    expect(draft.captureAll).toBe(false);
    expect(draft.durationMs).toBe(3_000);
    expect(draft.costUsd).toBe(0.1);
    expect(draft.tokens).toBe(10_000);
    expect(draft.statusCodes).toEqual([429]);
    expect(draft.statusRanges).toEqual([{ from: 500, to: 599 }]);
    expect(draft.errorCategories).toEqual(['rate_limited']);
    // Outcome rules absent from the saved filters must stay off, not be re-seeded from defaults.
    expect(draft.failedResponse).toBe(false);
  });

  it.each([
    { mode: 'off' as const },
    { mode: 'all' as const },
    {
      mode: 'filtered' as const,
      filters: [
        { type: 'failed_response' as const },
        { type: 'duration_ms' as const, op: 'gte' as const, value: 10_000 },
        { type: 'status_code' as const, codes: [429] },
      ],
    },
  ])('round-trips $mode through the draft unchanged', (config) => {
    expect(traceCaptureConfigFromDraft(traceCaptureDraftFromConfig(config))).toEqual(config);
  });
});

describe('model review calls follow the retained trace', () => {
  it('keeps reviewer calls on by default and omits the default from the config', () => {
    expect(traceCaptureDraftFromConfig({ mode: 'all' }).includeModelReviews).toBe(true);
    expect(traceCaptureConfigFromDraft(emptyDraft({ captureAll: true }))).toEqual({ mode: 'all' });
  });

  it('persists an explicit opt-out in every mode', () => {
    expect(traceCaptureConfigFromDraft(emptyDraft({ includeModelReviews: false }))).toEqual({
      mode: 'off',
      includeModelReviews: false,
    });
    expect(
      traceCaptureConfigFromDraft(emptyDraft({ captureAll: true, includeModelReviews: false })),
    ).toEqual({ mode: 'all', includeModelReviews: false });
    expect(
      traceCaptureConfigFromDraft(emptyDraft({ failedResponse: true, includeModelReviews: false })),
    ).toEqual({
      mode: 'filtered',
      filters: [{ type: 'failed_response' }],
      includeModelReviews: false,
    });
  });

  it('reads the saved opt-out back and treats it as a draft difference', () => {
    expect(traceCaptureDraftFromConfig({ mode: 'all', includeModelReviews: false })).toMatchObject({
      includeModelReviews: false,
    });
    expect(
      traceCaptureDraftsEqual(
        emptyDraft({ includeModelReviews: true }),
        emptyDraft({ includeModelReviews: false }),
      ),
    ).toBe(false);
  });
});

describe('value presence is the enabled flag', () => {
  it.each([
    ['slowRequest', { durationMs: 1_000 }],
    ['highCost', { costUsd: 1 }],
    ['highTokens', { tokens: 1_000 }],
    ['statusCode', { statusCodes: [429] }],
    ['statusCode', { statusRanges: [{ from: 500, to: 599 }] }],
    ['providerErrorCategory', { errorCategories: ['rate_limited'] }],
  ] as const)('treats %s as active once it holds a value', (key, patch) => {
    expect(traceCaptureRuleActive(emptyDraft(patch), key)).toBe(true);
    expect(traceCaptureRuleActive(emptyDraft(), key)).toBe(false);
  });

  it('emits a filter for exactly the rules holding a value', () => {
    expect(
      traceCaptureConfigFromDraft(
        emptyDraft({
          failedResponse: true,
          durationMs: 10_000,
          errorCategories: ['network_error'],
        }),
      ),
    ).toEqual({
      mode: 'filtered',
      filters: [
        { type: 'failed_response' },
        { type: 'duration_ms', op: 'gte', value: 10_000 },
        { type: 'provider_error_category', categories: ['network_error'] },
      ],
    });
  });

  it('omits a rule whose value was cleared', () => {
    expect(
      traceCaptureConfigFromDraft(
        emptyDraft({ failedResponse: true, durationMs: null, statusCodes: [] }),
      ),
    ).toEqual({ mode: 'filtered', filters: [{ type: 'failed_response' }] });
  });

  it('counts active rules regardless of which kind they are', () => {
    expect(traceCaptureActiveRuleCount(emptyDraft())).toBe(0);
    expect(
      traceCaptureActiveRuleCount(
        emptyDraft({ blockedRequest: true, tokens: 1_000, statusRanges: [{ from: 400, to: 499 }] }),
      ),
    ).toBe(3);
  });

  it('exposes one rule key per rendered rule row', () => {
    expect(TRACE_CAPTURE_RULE_KEYS).toHaveLength(
      TRACE_CAPTURE_TOGGLE_RULES.length + TRACE_CAPTURE_THRESHOLD_RULES.length + 2,
    );
  });
});

describe('presets stay within the server clamps', () => {
  // `normalizeGatewayTraceCaptureFilter` drops out-of-range values, so a preset outside the clamp
  // would present a choice that silently does nothing.
  const bounds = {
    durationMs: [1, 86_400_000],
    costUsd: [0, 1_000_000],
    tokens: [1, 1_000_000_000],
  } as const;

  it.each(TRACE_CAPTURE_THRESHOLD_RULES)('keeps every $label preset legal', (rule) => {
    const [min, max] = bounds[rule.field];
    expect(rule.presets.length).toBeGreaterThan(0);
    for (const preset of rule.presets) {
      expect(preset).toBeGreaterThanOrEqual(min);
      expect(preset).toBeLessThanOrEqual(max);
    }
    // Every preset must survive a round trip through the config.
    for (const preset of rule.presets) {
      const config = traceCaptureConfigFromDraft(emptyDraft({ [rule.field]: preset }));
      expect(config.mode).toBe('filtered');
      expect(config.filters).toHaveLength(1);
    }
  });

  it('keeps every status preset inside 100-599', () => {
    for (const chip of traceCaptureStatusChips(emptyDraft())) {
      if (chip.code !== undefined) {
        expect(chip.code).toBeGreaterThanOrEqual(100);
        expect(chip.code).toBeLessThanOrEqual(599);
      }
      if (chip.range) {
        expect(chip.range.from).toBeGreaterThanOrEqual(100);
        expect(chip.range.to).toBeLessThanOrEqual(599);
        expect(chip.range.from).toBeLessThanOrEqual(chip.range.to);
      }
    }
  });

  it('drops an out-of-range value loaded from a config instead of emitting it', () => {
    expect(
      traceCaptureConfigFromDraft(emptyDraft({ failedResponse: true, durationMs: 0 })),
    ).toEqual({ mode: 'filtered', filters: [{ type: 'failed_response' }] });
  });
});

describe('values outside the presets survive', () => {
  // A config authored through the API may hold any legal value; the UI must offer it rather than
  // quietly resetting it to a preset.
  it('adds a persisted threshold to the options, in order', () => {
    const rule = TRACE_CAPTURE_THRESHOLD_RULES[0];
    expect(traceCaptureThresholdOptions(rule, 2_000)).toEqual([
      1_000, 2_000, 3_000, 10_000, 30_000, 60_000,
    ]);
  });

  it('leaves the options untouched when the value is already a preset', () => {
    const rule = TRACE_CAPTURE_THRESHOLD_RULES[0];
    expect(traceCaptureThresholdOptions(rule, 3_000)).toEqual(rule.presets);
  });

  it('adds a persisted status code and range as extra chips', () => {
    const chips = traceCaptureStatusChips(
      emptyDraft({ statusCodes: [418], statusRanges: [{ from: 300, to: 399 }] }),
    );
    expect(chips.map((chip) => chip.label)).toContain('418');
    expect(chips.map((chip) => chip.label)).toContain('300-399');
  });

  it('does not duplicate a chip that a preset already covers', () => {
    const chips = traceCaptureStatusChips(
      emptyDraft({ statusCodes: [429], statusRanges: [{ from: 500, to: 599 }] }),
    );
    expect(chips.filter((chip) => chip.label === '429')).toHaveLength(1);
    expect(chips.filter((chip) => chip.label === '5xx')).toHaveLength(1);
  });
});

describe('selection state', () => {
  it('matches a status code and a range independently', () => {
    const draft = emptyDraft({ statusCodes: [429], statusRanges: [{ from: 500, to: 599 }] });
    expect(traceCaptureStatusSelected(draft, { id: '429', label: '429', code: 429 })).toBe(true);
    expect(traceCaptureStatusSelected(draft, { id: '408', label: '408', code: 408 })).toBe(false);
    expect(
      traceCaptureStatusSelected(draft, {
        id: '5xx',
        label: '5xx',
        range: { from: 500, to: 599 },
      }),
    ).toBe(true);
    expect(
      traceCaptureStatusSelected(draft, {
        id: '4xx',
        label: '4xx',
        range: { from: 400, to: 499 },
      }),
    ).toBe(false);
  });
});

describe('traceCaptureDraftsEqual', () => {
  it('ignores ordering of status codes and categories', () => {
    expect(
      traceCaptureDraftsEqual(
        emptyDraft({ statusCodes: [429, 408], errorCategories: ['a', 'b'] }),
        emptyDraft({ statusCodes: [408, 429], errorCategories: ['b', 'a'] }),
      ),
    ).toBe(true);
  });

  it('detects a changed threshold, status range and category', () => {
    expect(
      traceCaptureDraftsEqual(emptyDraft({ durationMs: 1_000 }), emptyDraft({ durationMs: 3_000 })),
    ).toBe(false);
    expect(
      traceCaptureDraftsEqual(
        emptyDraft({ statusRanges: [{ from: 400, to: 499 }] }),
        emptyDraft({ statusRanges: [{ from: 500, to: 599 }] }),
      ),
    ).toBe(false);
    expect(traceCaptureDraftsEqual(emptyDraft({ errorCategories: ['a'] }), emptyDraft())).toBe(
      false,
    );
  });

  it('separates the three readings of the selection', () => {
    expect(traceCaptureDraftsEqual(emptyDraft(), emptyDraft({ captureAll: true }))).toBe(false);
    expect(traceCaptureDraftsEqual(emptyDraft(), emptyDraft({ failedResponse: true }))).toBe(false);
    expect(
      traceCaptureDraftsEqual(
        emptyDraft({ captureAll: true }),
        emptyDraft({ failedResponse: true }),
      ),
    ).toBe(false);
  });

  it('ignores rule differences once Everything is selected, since none of them apply', () => {
    expect(
      traceCaptureDraftsEqual(
        emptyDraft({ captureAll: true, durationMs: 1_000 }),
        emptyDraft({ captureAll: true }),
      ),
    ).toBe(true);
  });
});

describe('formatting', () => {
  it.each([
    ['durationMs', 500, '500ms'],
    ['durationMs', 1_000, '1s'],
    ['durationMs', 3_000, '3s'],
    ['durationMs', 60_000, '1m'],
    ['costUsd', 0.01, '$0.01'],
    ['costUsd', 1, '$1'],
    ['tokens', 500, '500'],
    ['tokens', 10_000, '10k'],
    ['tokens', 1_000_000, '1M'],
  ] as const)('formats %s %s as %s', (field, value, expected) => {
    expect(formatTraceCaptureThreshold(field, value)).toBe(expected);
  });

  it.each([
    [{ code: 429 }, '429'],
    [{ range: { from: 400, to: 499 } }, '4xx'],
    [{ range: { from: 500, to: 599 } }, '5xx'],
    [{ range: { from: 300, to: 399 } }, '300-399'],
  ] as const)('formats a status entry', (entry, expected) => {
    expect(formatTraceCaptureStatus(entry)).toBe(expected);
  });
});

describe('error categories', () => {
  it('offers the gateway classifications without duplicates', () => {
    expect(TRACE_CAPTURE_ERROR_CATEGORIES).toContain('rate_limited');
    expect(TRACE_CAPTURE_ERROR_CATEGORIES).toContain('upstream_timeout');
    expect(new Set(TRACE_CAPTURE_ERROR_CATEGORIES).size).toBe(
      TRACE_CAPTURE_ERROR_CATEGORIES.length,
    );
  });
});

describe('traceCaptureSummary', () => {
  it('describes off and all', () => {
    expect(traceCaptureSummary({ mode: 'off' })).toMatchObject({ badge: 'Off', tone: 'off' });
    expect(traceCaptureSummary({ mode: 'all' })).toMatchObject({ badge: 'All', tone: 'all' });
  });

  it('reports the saved rule count as a bare number', () => {
    expect(
      traceCaptureSummary({
        mode: 'filtered',
        filters: [{ type: 'failed_response' }, { type: 'blocked_request' }],
      }),
    ).toMatchObject({ badge: '2', ariaLabel: 'Request traces: filtered, 2 rules' });
  });

  it('uses the singular for one rule', () => {
    expect(
      traceCaptureSummary({ mode: 'filtered', filters: [{ type: 'failed_response' }] }).ariaLabel,
    ).toBe('Request traces: filtered, 1 rule');
  });

  it('falls back to the default count the server would apply for empty filters', () => {
    expect(traceCaptureSummary({ mode: 'filtered', filters: [] }).badge).toBe('2');
  });
});
