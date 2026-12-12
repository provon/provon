import {
  DEFAULT_GATEWAY_TRACE_CAPTURE_FILTERS,
  type GatewayTraceCaptureConfig,
  type GatewayTraceCaptureFilter,
  type GatewayTraceCaptureMode,
} from '@provon/gateway/telemetry/trace-capture';

/**
 * Editable form state for Gateway Trace Capture.
 *
 * A rule is active because it *holds a value*, not because a separate checkbox says so. Presence is
 * the enabled flag: a threshold of `null` and an empty selection both mean "not recorded". That
 * removes the old duplicate representation, where a chip and a matching input row could disagree,
 * and removes the invalid-input class of failures — a chosen option is always well formed.
 *
 * The mode is *not* stored here. `off`, `filtered` and `all` are the three possible readings of one
 * selection — nothing selected, some rules selected, everything selected — so a separate mode
 * control could contradict the rules underneath it. `traceCaptureDraftMode` derives it instead.
 */
export interface TraceCaptureDraft {
  /** Capture everything, bypassing the rules below. Selecting it is what `all` means. */
  captureAll: boolean;
  /**
   * Include model-review spans under a retained request trace. On by default:
   * a kept block or failure should show the decision it relied on.
   */
  includeModelReviews: boolean;
  /** Outcome rules carry no parameter, so they stay plain toggles. */
  failedResponse: boolean;
  blockedRequest: boolean;
  recoveredRequest: boolean;
  /** Thresholds: `null` means the rule is off. */
  durationMs: number | null;
  costUsd: number | null;
  tokens: number | null;
  /** Status matching: empty means the rule is off. */
  statusCodes: number[];
  statusRanges: Array<{ from: number; to: number }>;
  /** Provider error classifications: empty means the rule is off. */
  errorCategories: string[];
}

/** Nothing selected, which reads as `off`. */
const EMPTY_DRAFT: TraceCaptureDraft = {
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
};

export type TraceCaptureRuleKey =
  | 'failedResponse'
  | 'blockedRequest'
  | 'recoveredRequest'
  | 'slowRequest'
  | 'highCost'
  | 'highTokens'
  | 'statusCode'
  | 'providerErrorCategory';

export type TraceCaptureIcon =
  | 'off'
  | 'filtered'
  | 'all'
  | 'failed'
  | 'blocked'
  | 'recovered'
  | 'slow'
  | 'cost'
  | 'tokens'
  | 'status'
  | 'category';

/**
 * The `all` row. It lives in the same list as the rules and reads as "instead of the rules below",
 * so the panel needs no mode tabs: the reading of the selection *is* the mode.
 */
export const TRACE_CAPTURE_ALL_ROW = {
  label: 'Everything',
  icon: 'all' as TraceCaptureIcon,
} as const;

/** Rules whose only state is on or off. */
export interface TraceCaptureToggleRule {
  key: Extract<TraceCaptureRuleKey, 'failedResponse' | 'blockedRequest' | 'recoveredRequest'>;
  label: string;
  icon: TraceCaptureIcon;
}

export const TRACE_CAPTURE_TOGGLE_RULES: readonly TraceCaptureToggleRule[] = [
  { key: 'failedResponse', label: 'Failed', icon: 'failed' },
  { key: 'blockedRequest', label: 'Blocked', icon: 'blocked' },
  { key: 'recoveredRequest', label: 'Recovered', icon: 'recovered' },
];

/** Rules parameterised by one chosen threshold. */
export interface TraceCaptureThresholdRule {
  key: Extract<TraceCaptureRuleKey, 'slowRequest' | 'highCost' | 'highTokens'>;
  field: 'durationMs' | 'costUsd' | 'tokens';
  label: string;
  icon: TraceCaptureIcon;
  presets: readonly number[];
}

export const TRACE_CAPTURE_THRESHOLD_RULES: readonly TraceCaptureThresholdRule[] = [
  {
    key: 'slowRequest',
    field: 'durationMs',
    label: 'Slow',
    icon: 'slow',
    presets: [1_000, 3_000, 10_000, 30_000, 60_000],
  },
  {
    key: 'highCost',
    field: 'costUsd',
    label: 'Costly',
    icon: 'cost',
    presets: [0.01, 0.1, 1, 10],
  },
  {
    key: 'highTokens',
    field: 'tokens',
    label: 'Large',
    icon: 'tokens',
    presets: [1_000, 10_000, 100_000, 1_000_000],
  },
];

/** Status presets. Each is either one code or one inclusive range. */
export interface TraceCaptureStatusPreset {
  id: string;
  label: string;
  code?: number;
  range?: { from: number; to: number };
}

export const TRACE_CAPTURE_STATUS_PRESETS: readonly TraceCaptureStatusPreset[] = [
  { id: '429', label: '429', code: 429 },
  { id: '408', label: '408', code: 408 },
  { id: '4xx', label: '4xx', range: { from: 400, to: 499 } },
  { id: '5xx', label: '5xx', range: { from: 500, to: 599 } },
];

/**
 * Provider error classifications, mirroring `GatewayErrorCategory`. That union has no runtime form,
 * so the list is restated here; `packages/gateway/src/error-classification.ts` is the source of
 * truth and any new category must be added in both places.
 */
export const TRACE_CAPTURE_ERROR_CATEGORIES: readonly string[] = [
  'rate_limited',
  'upstream_timeout',
  'upstream_overloaded',
  'upstream_server_error',
  'network_error',
  'auth_invalid',
  'permission_denied',
  'quota_exhausted',
  'billing_unavailable',
  'endpoint_not_found',
  'model_not_found',
  'model_unavailable',
  'context_length_exceeded',
  'invalid_request',
  'content_policy',
  'gateway_policy_blocked',
  'usage_limit_exceeded',
  'unknown',
];

/** Server-side clamps in `normalizeGatewayTraceCaptureFilter`, mirrored to keep presets legal. */
const DURATION_MS_MIN = 1;
const DURATION_MS_MAX = 86_400_000;
const COST_USD_MIN = 0;
const COST_USD_MAX = 1_000_000;
const TOKENS_MIN = 1;
const TOKENS_MAX = 1_000_000_000;
const STATUS_MIN = 100;
const STATUS_MAX = 599;

function findFilter(
  filters: readonly GatewayTraceCaptureFilter[],
  type: GatewayTraceCaptureFilter['type'],
): GatewayTraceCaptureFilter | undefined {
  return filters.find((filter) => filter.type === type);
}

function threshold(
  filters: readonly GatewayTraceCaptureFilter[],
  type: 'duration_ms' | 'cost_usd' | 'tokens',
): number | null {
  const filter = findFilter(filters, type);
  return filter && 'value' in filter ? filter.value : null;
}

/**
 * Projects a saved config into an editable draft.
 *
 * `off` has no rules by definition, so it seeds an empty selection — anything else would show rules
 * that are not in force. `all` selects only the Everything row. For `filtered`, a config with no
 * filters cannot occur (the server substitutes its defaults), but it is handled the same way as
 * `off` rather than inventing a selection.
 */
export function traceCaptureDraftFromConfig(config: GatewayTraceCaptureConfig): TraceCaptureDraft {
  const includeModelReviews = config.includeModelReviews !== false;
  if (config.mode !== 'filtered') {
    return { ...EMPTY_DRAFT, includeModelReviews, captureAll: config.mode === 'all' };
  }

  const filters: readonly GatewayTraceCaptureFilter[] =
    config.filters && config.filters.length > 0
      ? config.filters
      : DEFAULT_GATEWAY_TRACE_CAPTURE_FILTERS;

  const status = findFilter(filters, 'status_code');
  const category = findFilter(filters, 'provider_error_category');

  return {
    captureAll: false,
    includeModelReviews,
    failedResponse: Boolean(findFilter(filters, 'failed_response')),
    blockedRequest: Boolean(findFilter(filters, 'blocked_request')),
    recoveredRequest: Boolean(findFilter(filters, 'recovered_request')),
    durationMs: threshold(filters, 'duration_ms'),
    costUsd: threshold(filters, 'cost_usd'),
    tokens: threshold(filters, 'tokens'),
    statusCodes: status?.type === 'status_code' ? [...(status.codes ?? [])] : [],
    statusRanges:
      status?.type === 'status_code' ? (status.ranges ?? []).map((range) => ({ ...range })) : [],
    errorCategories: category?.type === 'provider_error_category' ? [...category.categories] : [],
  };
}

/** True when the rule currently holds a value, which is the same thing as being enabled. */
export function traceCaptureRuleActive(
  draft: TraceCaptureDraft,
  key: TraceCaptureRuleKey,
): boolean {
  if (key === 'failedResponse') return draft.failedResponse;
  if (key === 'blockedRequest') return draft.blockedRequest;
  if (key === 'recoveredRequest') return draft.recoveredRequest;
  if (key === 'slowRequest') return draft.durationMs !== null;
  if (key === 'highCost') return draft.costUsd !== null;
  if (key === 'highTokens') return draft.tokens !== null;
  if (key === 'statusCode') return draft.statusCodes.length > 0 || draft.statusRanges.length > 0;
  return draft.errorCategories.length > 0;
}

/**
 * Reads the mode out of the selection. `Everything` wins over the individual rules, so the panel
 * never has to claim that both are in force at once.
 */
export function traceCaptureDraftMode(draft: TraceCaptureDraft): GatewayTraceCaptureMode {
  if (draft.captureAll) return 'all';
  return traceCaptureActiveRuleCount(draft) > 0 ? 'filtered' : 'off';
}

export function traceCaptureActiveRuleCount(draft: TraceCaptureDraft): number {
  return TRACE_CAPTURE_RULE_KEYS.filter((key) => traceCaptureRuleActive(draft, key)).length;
}

export const TRACE_CAPTURE_RULE_KEYS: readonly TraceCaptureRuleKey[] = [
  'failedResponse',
  'blockedRequest',
  'recoveredRequest',
  'slowRequest',
  'highCost',
  'highTokens',
  'statusCode',
  'providerErrorCategory',
];

/**
 * Converts a draft into a config.
 *
 * Only rules holding a value contribute a filter, and every value originates from a bounded preset
 * or a previously persisted config, so there is no invalid-input path.
 *
 * Clearing the last rule now *is* how you turn capture off, so it needs no error: the empty
 * selection maps to `{ mode: 'off' }`. What must not happen is sending `filtered` with no filters,
 * which the server would rewrite into its three defaults — the opposite of what was asked for.
 */
export function traceCaptureConfigFromDraft(draft: TraceCaptureDraft): GatewayTraceCaptureConfig {
  const mode = traceCaptureDraftMode(draft);
  const modelReviews = draft.includeModelReviews ? {} : { includeModelReviews: false };
  if (mode !== 'filtered') return { mode, ...modelReviews };

  const filters: GatewayTraceCaptureFilter[] = [];
  if (draft.failedResponse) filters.push({ type: 'failed_response' });
  if (draft.blockedRequest) filters.push({ type: 'blocked_request' });
  if (draft.recoveredRequest) filters.push({ type: 'recovered_request' });
  if (inRange(draft.durationMs, DURATION_MS_MIN, DURATION_MS_MAX)) {
    filters.push({ type: 'duration_ms', op: 'gte', value: draft.durationMs });
  }
  if (inRange(draft.costUsd, COST_USD_MIN, COST_USD_MAX)) {
    filters.push({ type: 'cost_usd', op: 'gte', value: draft.costUsd });
  }
  if (inRange(draft.tokens, TOKENS_MIN, TOKENS_MAX)) {
    filters.push({ type: 'tokens', op: 'gte', value: draft.tokens });
  }

  const codes = draft.statusCodes.filter(isStatus);
  const ranges = draft.statusRanges.filter(
    (range) => isStatus(range.from) && isStatus(range.to) && range.from <= range.to,
  );
  if (codes.length > 0 || ranges.length > 0) {
    filters.push({
      type: 'status_code',
      ...(codes.length > 0 ? { codes } : {}),
      ...(ranges.length > 0 ? { ranges } : {}),
    });
  }

  const categories = draft.errorCategories.filter(Boolean);
  if (categories.length > 0) {
    filters.push({ type: 'provider_error_category', categories });
  }

  // `mode === 'filtered'` means at least one rule is active, so this is unreachable; it is kept as
  // an explicit guard because sending empty filters would silently become the server's defaults.
  if (filters.length === 0) return { mode: 'off', ...modelReviews };
  return { mode: 'filtered', filters, ...modelReviews };
}

/** Structural equality used to suppress redundant writes. */
export function traceCaptureDraftsEqual(a: TraceCaptureDraft, b: TraceCaptureDraft): boolean {
  if (a.includeModelReviews !== b.includeModelReviews) return false;
  const mode = traceCaptureDraftMode(a);
  if (mode !== traceCaptureDraftMode(b)) return false;
  // Under `all` and `off` no rule reaches the config, so rule differences are not real changes.
  if (mode !== 'filtered') return true;
  return (
    a.failedResponse === b.failedResponse &&
    a.blockedRequest === b.blockedRequest &&
    a.recoveredRequest === b.recoveredRequest &&
    a.durationMs === b.durationMs &&
    a.costUsd === b.costUsd &&
    a.tokens === b.tokens &&
    sameNumbers(a.statusCodes, b.statusCodes) &&
    sameRanges(a.statusRanges, b.statusRanges) &&
    sameStrings(a.errorCategories, b.errorCategories)
  );
}

export interface TraceCaptureSummary {
  /** Short badge text: `Off`, `All`, or the active rule count. */
  badge: string;
  ariaLabel: string;
  tone: 'off' | 'all' | 'filtered';
  icon: TraceCaptureIcon;
}

/** Describes the *saved* config for the trigger, including how many rules are active. */
export function traceCaptureSummary(config: GatewayTraceCaptureConfig): TraceCaptureSummary {
  if (config.mode === 'off') {
    return { badge: 'Off', ariaLabel: 'Request traces: off', tone: 'off', icon: 'off' };
  }
  if (config.mode === 'all') {
    return {
      badge: 'All',
      ariaLabel: 'Request traces: all requests',
      tone: 'all',
      icon: 'all',
    };
  }
  const count = (
    config.filters && config.filters.length > 0
      ? config.filters
      : DEFAULT_GATEWAY_TRACE_CAPTURE_FILTERS
  ).length;
  return {
    badge: String(count),
    ariaLabel: `Request traces: filtered, ${count} ${count === 1 ? 'rule' : 'rules'}`,
    tone: 'filtered',
    icon: 'filtered',
  };
}

/** Compact threshold label, e.g. `10s`, `1.5k`, `$0.01`. */
export function formatTraceCaptureThreshold(
  field: TraceCaptureThresholdRule['field'],
  value: number,
): string {
  if (field === 'durationMs') {
    if (value >= 60_000 && value % 60_000 === 0) return `${value / 60_000}m`;
    if (value >= 1_000) return `${trimZeros(value / 1_000)}s`;
    return `${value}ms`;
  }
  if (field === 'costUsd') return `$${trimZeros(value)}`;
  if (value >= 1_000_000) return `${trimZeros(value / 1_000_000)}M`;
  if (value >= 1_000) return `${trimZeros(value / 1_000)}k`;
  return String(value);
}

/** Label for one status code or range, used for presets and for values loaded from a config. */
export function formatTraceCaptureStatus(entry: {
  code?: number;
  range?: { from: number; to: number };
}): string {
  if (entry.code !== undefined) return String(entry.code);
  if (entry.range) {
    if (entry.range.from === 400 && entry.range.to === 499) return '4xx';
    if (entry.range.from === 500 && entry.range.to === 599) return '5xx';
    return `${entry.range.from}-${entry.range.to}`;
  }
  return '';
}

/**
 * Status chips to render: the presets, plus anything persisted that no preset covers, so a config
 * authored through the API round-trips instead of being silently rewritten.
 */
export function traceCaptureStatusChips(
  draft: TraceCaptureDraft,
): readonly TraceCaptureStatusPreset[] {
  const chips = [...TRACE_CAPTURE_STATUS_PRESETS];
  for (const code of draft.statusCodes) {
    if (!chips.some((chip) => chip.code === code)) {
      chips.push({ id: `code-${code}`, label: String(code), code });
    }
  }
  for (const range of draft.statusRanges) {
    if (!chips.some((chip) => chip.range?.from === range.from && chip.range?.to === range.to)) {
      chips.push({
        id: `range-${range.from}-${range.to}`,
        label: formatTraceCaptureStatus({ range }),
        range,
      });
    }
  }
  return chips;
}

/**
 * Threshold options to render: the presets, plus the persisted value when it is not one of them, for
 * the same round-trip reason.
 */
export function traceCaptureThresholdOptions(
  rule: TraceCaptureThresholdRule,
  current: number | null,
): readonly number[] {
  if (current === null || rule.presets.includes(current)) return rule.presets;
  return [...rule.presets, current].sort((a, b) => a - b);
}

export function traceCaptureStatusSelected(
  draft: TraceCaptureDraft,
  preset: TraceCaptureStatusPreset,
): boolean {
  if (preset.code !== undefined) return draft.statusCodes.includes(preset.code);
  if (preset.range) {
    return draft.statusRanges.some(
      (range) => range.from === preset.range?.from && range.to === preset.range?.to,
    );
  }
  return false;
}

function inRange(value: number | null, min: number, max: number): value is number {
  return value !== null && Number.isFinite(value) && value >= min && value <= max;
}

function isStatus(value: number): boolean {
  return Number.isInteger(value) && value >= STATUS_MIN && value <= STATUS_MAX;
}

function trimZeros(value: number): string {
  return String(Number(value.toFixed(6)));
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort((x, y) => x - y);
  const sortedB = [...b].sort((x, y) => x - y);
  return sortedA.every((value, index) => value === sortedB[index]);
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((value, index) => value === sortedB[index]);
}

function sameRanges(
  a: readonly { from: number; to: number }[],
  b: readonly { from: number; to: number }[],
): boolean {
  if (a.length !== b.length) return false;
  const key = (range: { from: number; to: number }) => `${range.from}-${range.to}`;
  const sortedA = [...a].map(key).sort();
  const sortedB = [...b].map(key).sort();
  return sortedA.every((value, index) => value === sortedB[index]);
}
