import type { GatewayPlugin } from '@provon/gateway/request/pipeline';
import type { GatewayPluginConfig } from '@provon/gateway/settings/schema';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import { BUILTIN_GATEWAY_PLUGIN_IDS, type BuiltinGatewayPluginId } from './builtin-plugin-ids.js';
import { createGatewayGuardrailAdmissionPlugin } from './guardrails/admission.js';
import { createAvailabilityPlugin } from './availability.js';
import { createGatewayObservabilityConfigPlugin } from './observability-config.js';
import { createGatewayResponseTransformPlugin } from './response-transform.js';
import { createGatewayTelemetryPlugin } from './telemetry.js';
import { createGatewayInputGuardrailPlugin } from './guardrails/input.js';
import { createGatewayOutputGuardrailPlugin } from './guardrails/output.js';
import { createGatewayExactResponseCachePlugin } from './exact-response-cache.js';
import { createGatewayUsageLimitPlugin } from './usage-limits.js';
import { createModelCreditReservationPlugin } from './model-credit-reservation.js';
import { createUsageCapturePlugin } from '@provon/gateway/request/usage-capture';
import { createModelCapabilityAdmissionPlugin } from '@provon/gateway/request/model-capability-admission';

export type GatewayBuiltinPluginFactory = (
  input: GatewayServiceRequestInput,
  id: BuiltinGatewayPluginId,
  config: GatewayPluginConfig | undefined,
) => GatewayPlugin;

export type GatewayBuiltinPluginRegistry = Record<
  BuiltinGatewayPluginId,
  GatewayBuiltinPluginFactory
>;

interface GatewayCompiledPluginPlanEntry {
  id: BuiltinGatewayPluginId;
  config?: GatewayPluginConfig;
}

interface GatewayCompiledPluginPlan {
  entries: readonly GatewayCompiledPluginPlanEntry[];
}

const EXPLICIT_CONFIG_GATEWAY_PLUGIN_IDS = new Set<string>(['provon.cache.exact']);
const EMPTY_GATEWAY_PLUGIN_CONFIGS: readonly GatewayPluginConfig[] = [];
const PLAN_CACHE_LIMIT = 256;
const planCache = new WeakMap<readonly GatewayPluginConfig[], GatewayCompiledPluginPlan>();
const planCacheByValue = new Map<string, GatewayCompiledPluginPlan>();

const GATEWAY_PLUGIN_REGISTRY: GatewayBuiltinPluginRegistry = {
  'provon.availability': () => createAvailabilityPlugin(),
  'provon.cache.exact': createGatewayExactResponseCachePlugin,
  'provon.usage-limits': createGatewayUsageLimitPlugin,
  'provon.observability-config': () => createGatewayObservabilityConfigPlugin(),
  'provon.guard.input': createGatewayInputGuardrailPlugin,
  'provon.guard.output': createGatewayOutputGuardrailPlugin,
  'provon.guard.admission': () => createGatewayGuardrailAdmissionPlugin(),
  'provon.response-transform': createGatewayResponseTransformPlugin,
  'provon.settlement-telemetry': createGatewayTelemetryPlugin,
  'provon.usage-capture': () => createUsageCapturePlugin(),
  'provon.model-capability-admission': (input) =>
    createModelCapabilityAdmissionPlugin({
      resolveCaps: (model) => input.opts.managedProvider?.modelCaps(model) ?? null,
    }),
  'provon.model-credit-reservation': (input, id) => {
    const deps = input.opts.modelCreditReservationDeps;
    if (!deps) return { id, category: 'usage', version: 1, priority: 500, phases: {} };
    return createModelCreditReservationPlugin({
      usageHook: deps.usageHook,
      now: deps.now,
      ...(deps.pricing ? { pricing: deps.pricing } : {}),
      ...(deps.holdGatewayEvents !== undefined
        ? { holdGatewayEvents: deps.holdGatewayEvents }
        : {}),
    });
  },
};

export function createDefaultGatewayPlugins(input: GatewayServiceRequestInput): GatewayPlugin[] {
  return createConfiguredGatewayPlugins(input, input.opts.plugins ?? EMPTY_GATEWAY_PLUGIN_CONFIGS);
}

export function createConfiguredGatewayPlugins(
  input: GatewayServiceRequestInput,
  configs: readonly GatewayPluginConfig[],
): GatewayPlugin[] {
  return compileGatewayPluginPlan(configs).entries.map((entry) => {
    const plugin = GATEWAY_PLUGIN_REGISTRY[entry.id](input, entry.id, entry.config);
    const priority = normalizedPriority(entry.config?.priority, plugin.priority);
    return priority === plugin.priority ? plugin : { ...plugin, priority };
  });
}

function compileGatewayPluginPlan(
  configs: readonly GatewayPluginConfig[],
): GatewayCompiledPluginPlan {
  const cached = planCache.get(configs);
  if (cached) return cached;
  const key = stableJsonStringify(configs);
  const cachedByValue = planCacheByValue.get(key);
  if (cachedByValue) {
    planCache.set(configs, cachedByValue);
    return cachedByValue;
  }
  const configByName = new Map(configs.map((config) => [config.id, config]));
  const entries = BUILTIN_GATEWAY_PLUGIN_IDS.flatMap<GatewayCompiledPluginPlanEntry>((id) => {
    const config = configByName.get(id);
    if (!config && EXPLICIT_CONFIG_GATEWAY_PLUGIN_IDS.has(id)) return [];
    if (config?.enabled === false) return [];
    return config ? [{ id, config }] : [{ id }];
  });
  const plan = { entries };
  planCache.set(configs, plan);
  if (planCacheByValue.size >= PLAN_CACHE_LIMIT) planCacheByValue.clear();
  planCacheByValue.set(key, plan);
  return plan;
}

function normalizedPriority(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function stableJsonStringify(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map(stableJsonStringify).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries
      .map(([key, entryValue]) => `${JSON.stringify(key)}:${stableJsonStringify(entryValue)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
