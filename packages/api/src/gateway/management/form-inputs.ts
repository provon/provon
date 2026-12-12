import {
  GUARDRAIL_PLUGIN_IDS,
  GUARDRAIL_RULES_BY_PLUGIN_ID,
  type GuardrailRuleId,
} from '@provon/guardrails/catalog';
import {
  GUARDRAIL_PROFILE_SCHEMA,
  orderGuardrailProfileEntries,
  type GuardrailProfile,
  type GuardrailProfileEntry,
} from '@provon/guardrails/profile';
import { normalizeGuardrailConfig } from '@provon/guardrails/config';
import { assertGuardrailRule, assertRuleCategories } from '@provon/guardrails/validation';
import type { GatewayAutoRouterConfig } from '@provon/gateway/routing/types';
import type { GuardrailAction, GuardrailConfig, GuardrailMode } from '@provon/guardrails/types';
import type {
  GatewayIntegrationConfig,
  GatewayPluginConfig,
} from '@provon/gateway/settings/schema';
import type {
  GatewayTraceCaptureFilter,
  GatewayTraceCaptureMode,
} from '@provon/gateway/telemetry/trace-capture';
import {
  DEFAULT_GATEWAY_TRACE_CAPTURE_FILTERS,
  defaultGatewayTraceCaptureConfig,
} from '@provon/gateway/telemetry/trace-capture';
import type { GatewayModelPolicyRule } from '@provon/gateway/routing/model-policy';
import { normalizeGatewayModelPolicyRules } from '@provon/gateway/routing/model-policy';
import { assertGuardrailPluginAction } from '@provon/guardrails/catalog';
import { optionalString, isRecord } from '../../http/request/payload.js';

export interface GuardrailRuleJson {
  rule: string;
  enabled: boolean;
  action: GuardrailAction;
  priority?: number;
  params?: Record<string, unknown>;
}

export interface GuardrailsJsonInput {
  mode: GuardrailMode;
  rules: GuardrailRuleJson[];
  parallelChecks?: boolean;
}

export function normalizeGatewayModelPoliciesFromJson(value: unknown): GatewayModelPolicyRule[] {
  return normalizeGatewayModelPolicyRules(value);
}

/**
 * Validates the model policy block of a whole settings config before the service
 * stores it. The service normalizes the config as a whole; running the policy
 * normalizer here keeps a structural policy error a 400 at the route instead of
 * surfacing as an internal error.
 */
export function assertGatewayModelPoliciesConfig(config: unknown): void {
  if (!isRecord(config) || config.modelPolicies === undefined) return;
  normalizeGatewayModelPolicyRules(config.modelPolicies);
}

export function normalizeGatewayAutoRouterFromJson(value: unknown): GatewayAutoRouterConfig | null {
  if (!isRecord(value)) return null;
  const allowedModels = parseStringArray(value.allowedModels).map((entry) => entry.toLowerCase());
  const qualityCostTradeoff = parseIntegerInRange(value.qualityCostTradeoff, 5, 0, 10);
  return {
    enabled: parseBoolean(value.enabled, true),
    ...(allowedModels.length > 0 ? { allowedModels } : {}),
    qualityCostTradeoff,
  };
}

export function normalizeGatewayGuardrailsFromJson(value: unknown): NormalizedGatewayGuardrails {
  const input = isRecord(value) ? value : {};
  const guardrails = normalizeGuardrailConfig(input);
  const rules = Array.isArray(input.rules) ? input.rules : [];
  return {
    guardrails,
    plugins: rules.flatMap((entry: unknown, index: number) => {
      if (!isRecord(entry)) return [];
      const rule = optionalString(entry.rule);
      if (!rule) return [];
      const id = GUARDRAIL_PLUGIN_IDS[rule as GuardrailRuleId];
      if (!id) throw new Error(`rules[${index}].rule: Unknown guardrail rule: ${rule}`);
      const paramsRecord = isRecord(entry.params) ? entry.params : {};
      // Disabled rules keep their draft config unvalidated: the registry never
      // compiles them, and validation re-runs when the rule is enabled.
      try {
        if (entry.enabled !== false) {
          assertGuardrailRule(rule, entry.action, paramsRecord);
          assertRuleCategories(rule, paramsRecord);
        }
      } catch (error) {
        throw new Error(
          `rules[${index}]: ${error instanceof Error ? error.message : 'invalid guardrail rule'}`,
        );
      }
      const action = normalizeChoice(
        entry.action,
        ['audit', 'block', 'transform'],
        'audit',
      ) as GuardrailAction;
      const params = isRecord(entry.params) ? entry.params : {};
      const priority =
        typeof entry.priority === 'number' && Number.isInteger(entry.priority)
          ? Math.max(0, entry.priority)
          : undefined;
      return [
        {
          id,
          enabled: typeof entry.enabled === 'boolean' ? entry.enabled : true,
          ...(priority === undefined ? {} : { priority }),
          config: { action, ...params },
        },
      ];
    }),
  };
}

/** Projects the stored gateway settings into the transferable Profile document. */
export function gatewayGuardrailProfile(
  config: GatewayIntegrationConfig | null | undefined,
): GuardrailProfile {
  const rules: GuardrailProfileEntry[] = [];
  for (const plugin of config?.plugins ?? []) {
    const rule = GUARDRAIL_RULES_BY_PLUGIN_ID[plugin.id];
    if (!rule) continue;
    const { action, ...params } = plugin.config ?? {};
    rules.push({
      rule,
      enabled: plugin.enabled !== false,
      action: normalizeChoice(action, ['audit', 'block', 'transform'], 'audit') as GuardrailAction,
      params,
    });
  }
  const parallelChecks = config?.guardrails?.parallelChecks;
  return {
    schema: GUARDRAIL_PROFILE_SCHEMA,
    mode: config?.guardrails?.mode ?? 'enforce',
    ...(parallelChecks === undefined ? {} : { parallelChecks }),
    rules: orderGuardrailProfileEntries(rules),
  };
}

export function normalizeGatewayObservabilityFromJson(
  value: unknown,
): NonNullable<GatewayIntegrationConfig['observability']> {
  const input = isRecord(value) ? value : {};
  const traceCapture = isRecord(input.traceCapture) ? input.traceCapture : {};
  const mode = normalizeChoice<GatewayTraceCaptureMode>(
    traceCapture.mode,
    ['off', 'all', 'filtered'],
    defaultGatewayTraceCaptureConfig().mode,
  );
  const filters = Array.isArray(traceCapture.filters)
    ? traceCapture.filters.filter((filter): filter is GatewayTraceCaptureFilter =>
        isRecord(filter) && typeof filter.type === 'string' ? true : false,
      )
    : [];
  const includeModelReviews =
    typeof traceCapture.includeModelReviews === 'boolean'
      ? traceCapture.includeModelReviews
      : (defaultGatewayTraceCaptureConfig().includeModelReviews ?? true);
  return {
    traceCapture: {
      mode,
      ...(mode === 'filtered'
        ? { filters: filters.length > 0 ? filters : [...DEFAULT_GATEWAY_TRACE_CAPTURE_FILTERS] }
        : {}),
      includeModelReviews,
    },
  };
}

export function normalizeGatewayModelPolicies(formData: FormData): GatewayModelPolicyRule[] {
  const text = optionalString(formData.get('modelPolicies'));
  if (!text) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Model policies are not valid JSON');
  }
  return normalizeGatewayModelPolicyRules(parsed);
}

export function normalizeGatewayAutoRouter(formData: FormData): GatewayAutoRouterConfig | null {
  const text = optionalString(formData.get('autoRouter'));
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Auto Router config is not valid JSON');
  }
  return parseAutoRouterConfig(parsed);
}

export function applyGatewayModelPolicies(
  config: GatewayIntegrationConfig,
  modelPolicies: GatewayModelPolicyRule[],
  autoRouter: GatewayAutoRouterConfig | null | undefined = undefined,
): GatewayIntegrationConfig {
  const next: GatewayIntegrationConfig = {
    ...config,
    providers: config.providers,
  };
  if (modelPolicies.length > 0) next.modelPolicies = modelPolicies;
  else delete next.modelPolicies;
  if (autoRouter !== undefined) {
    if (autoRouter) next.autoRouter = autoRouter;
    else delete next.autoRouter;
  }
  return next;
}

export function normalizeGatewayObservability(
  formData: FormData,
): NonNullable<GatewayIntegrationConfig['observability']> {
  const mode = normalizeChoice<GatewayTraceCaptureMode>(
    formData.get('traceCaptureMode'),
    ['off', 'all', 'filtered'],
    defaultGatewayTraceCaptureConfig().mode,
  );
  const selectedFilters = new Set(
    formData.getAll('traceCaptureFilter').map((value) => String(value)),
  );
  const filters: GatewayTraceCaptureFilter[] = [];
  if (selectedFilters.has('failed_response')) filters.push({ type: 'failed_response' });
  if (selectedFilters.has('blocked_request')) filters.push({ type: 'blocked_request' });
  if (selectedFilters.has('recovered_request')) filters.push({ type: 'recovered_request' });
  if (selectedFilters.has('duration_ms')) {
    filters.push({
      type: 'duration_ms',
      op: 'gte',
      value: parsePositiveNumber(formData.get('traceDurationMs'), 10_000),
    });
  }
  if (selectedFilters.has('cost_usd')) {
    filters.push({
      type: 'cost_usd',
      op: 'gte',
      value: parsePositiveNumber(formData.get('traceCostUsd'), 1),
    });
  }
  if (selectedFilters.has('tokens')) {
    filters.push({
      type: 'tokens',
      op: 'gte',
      value: parsePositiveInteger(formData.get('traceTokens'), 10_000),
    });
  }
  if (selectedFilters.has('status_code')) {
    const status = parseTraceStatusCodes(optionalString(formData.get('traceStatusCodes')));
    if (status) filters.push({ type: 'status_code', ...status });
  }
  if (selectedFilters.has('provider_error_category')) {
    const categories = stringList(formData.get('traceProviderErrorCategories'));
    if (categories.length > 0) filters.push({ type: 'provider_error_category', categories });
  }
  return {
    traceCapture: {
      mode,
      ...(mode === 'filtered'
        ? { filters: filters.length > 0 ? filters : [...DEFAULT_GATEWAY_TRACE_CAPTURE_FILTERS] }
        : {}),
      includeModelReviews: formData.get('traceCaptureIncludeModelReviews') !== 'false',
    },
  };
}

export function applyGatewayObservability(
  config: GatewayIntegrationConfig,
  observability: NonNullable<GatewayIntegrationConfig['observability']>,
): GatewayIntegrationConfig {
  return {
    ...config,
    providers: config.providers,
    observability,
  };
}

export interface NormalizedGatewayGuardrails {
  guardrails: GuardrailConfig;
  plugins: GatewayPluginConfig[];
}

export function normalizeGatewayGuardrails(formData: FormData): NormalizedGatewayGuardrails {
  const guardrails = normalizeGuardrailConfig({
    mode: formData.get('guardrailMode'),
    ...(formData.get('guardrailParallelChecks') === 'true' ? { parallelChecks: true } : {}),
  });
  const rules = formData.getAll('guardrailRule').map((value) => String(value));
  const enabled = new Set(formData.getAll('guardrailEnabled').map((value) => String(value)));
  const actions = formData.getAll('guardrailAction');
  const priorities = formData.getAll('guardrailPriority');
  const params = formData.getAll('guardrailParams');

  return {
    guardrails,
    plugins: rules.flatMap((rule, index) => {
      const normalizedRule = optionalString(rule);
      if (!normalizedRule) return [];
      const id = GUARDRAIL_PLUGIN_IDS[normalizedRule as GuardrailRuleId];
      if (!id) return [];
      const ruleEnabled = enabled.has(normalizedRule);
      // Validate the raw action before normalization coerces an unsupported
      // value to 'audit'; parseGuardrailParams re-runs the full assert with
      // the parsed params (including direction restrictions) for enabled rules.
      if (ruleEnabled) assertGuardrailPluginAction(id, { action: actions[index] });
      const action = normalizeChoice(
        actions[index],
        ['audit', 'block', 'transform'],
        'audit',
      ) as GuardrailAction;
      const priority = parseOptionalNonNegativeInteger(priorities[index]);
      return [
        {
          id,
          enabled: ruleEnabled,
          ...(priority === undefined ? {} : { priority }),
          config: {
            action,
            ...parseGuardrailParams(params[index], normalizedRule, action, ruleEnabled),
          },
        },
      ];
    }),
  };
}

export function applyGatewayGuardrails(
  config: GatewayIntegrationConfig,
  input: NormalizedGatewayGuardrails,
): GatewayIntegrationConfig {
  const guardrailPluginIds = new Set(Object.values(GUARDRAIL_PLUGIN_IDS));
  const existingPlugins = (config.plugins ?? []).filter(
    (plugin) => !guardrailPluginIds.has(plugin.id),
  );
  return {
    ...config,
    providers: config.providers,
    guardrails: input.guardrails,
    plugins: [...existingPlugins, ...input.plugins],
  };
}

function parseAutoRouterConfig(value: unknown): GatewayAutoRouterConfig | null {
  if (!isRecord(value)) return null;
  const allowedModels = parseStringArray(value.allowedModels).map((entry) => entry.toLowerCase());
  const qualityCostTradeoff = parseIntegerInRange(value.qualityCostTradeoff, 5, 0, 10);
  return {
    enabled: parseBoolean(value.enabled, true),
    ...(allowedModels.length > 0 ? { allowedModels } : {}),
    qualityCostTradeoff,
  };
}

function parseBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function parseIntegerInRange(value: unknown, fallback: number, min: number, max: number): number {
  const number =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isInteger(number) || number < min || number > max) return fallback;
  return number;
}

function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function normalizeChoice<const T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof value === 'string' && allowed.includes(value as T) ? (value as T) : fallback;
}

function parseOptionalNonNegativeInteger(value: unknown): number | undefined {
  const text = optionalString(value);
  if (!text) return undefined;
  const parsed = Number(text);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function parsePositiveInteger(value: unknown, fallback: number): number {
  const text = optionalString(value);
  if (!text) return fallback;
  const parsed = Number(text);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parsePositiveNumber(value: unknown, fallback: number): number {
  const text = optionalString(value);
  if (!text) return fallback;
  const parsed = Number(text);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function stringList(value: unknown): string[] {
  const text = optionalString(value);
  if (!text) return [];
  return [
    ...new Set(
      text
        .split(/[\n,]/)
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ];
}

function parseGuardrailParams(
  value: unknown,
  rule: string,
  action: unknown,
  enabled: boolean,
): Record<string, unknown> {
  const text = optionalString(value);
  if (!text) {
    if (enabled) assertGuardrailRule(rule, action, {});
    return {};
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    const params = isRecord(parsed) ? parsed : {};
    if (enabled) {
      assertRuleCategories(rule, params);
      assertGuardrailRule(rule, action, params);
    }
    return params;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error('Guardrail params must be valid JSON objects');
    }
    throw error;
  }
}

/**
 * Rule-specific validation shared by the JSON API and the form-data path, so
 * structural mistakes fail at settings write time (400) rather than at request
 * time. The semantic plugin carries multiple policies; the injection plugin
 * only accepts audit/block.
 */
function parseFallbackStatusCodes(value: string | null): {
  statusCodes?: number[];
  statusRanges?: Array<{ from: number; to: number }>;
} {
  if (!value) return { statusCodes: [429], statusRanges: [{ from: 500, to: 599 }] };

  const statusCodes = new Set<number>();
  const statusRanges: Array<{ from: number; to: number }> = [];
  for (const part of value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)) {
    const rangeMatch = /^(\d{3})\s*-\s*(\d{3})$/.exec(part);
    if (rangeMatch) {
      const from = normalizeStatusCode(Number(rangeMatch[1]));
      const to = normalizeStatusCode(Number(rangeMatch[2]));
      if (from === null || to === null || from > to) {
        throw new Error(`Invalid fallback status range: ${part}`);
      }
      statusRanges.push({ from, to });
      continue;
    }
    const code = normalizeStatusCode(Number(part));
    if (code === null) throw new Error(`Invalid fallback status code: ${part}`);
    statusCodes.add(code);
  }

  return {
    ...(statusCodes.size > 0 ? { statusCodes: [...statusCodes] } : {}),
    ...(statusRanges.length > 0 ? { statusRanges } : {}),
  };
}

function parseTraceStatusCodes(value: string | null): {
  codes?: number[];
  ranges?: Array<{ from: number; to: number }>;
} | null {
  if (!value) return null;
  const parsed = parseFallbackStatusCodes(value);
  const codes = parsed.statusCodes;
  const ranges = parsed.statusRanges;
  return codes || ranges ? { ...(codes ? { codes } : {}), ...(ranges ? { ranges } : {}) } : null;
}

function normalizeStatusCode(value: number): number | null {
  return Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
}
