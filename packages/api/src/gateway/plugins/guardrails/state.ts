import type { GatewayPipelineContext } from '@provon/gateway/request/pipeline';
import type { GuardrailDecision, GuardrailCheckRecord } from '@provon/guardrails/types';
import { RedactionTokens } from '@provon/guardrails/sensitive/redaction-tokens';
import {
  createKeyedPseudonymizer,
  type SensitiveValueReplacer,
} from '@provon/guardrails/sensitive/pseudonym';
import { requiresPseudonymizationKey } from '@provon/guardrails/sensitive/redaction-mode';
import type { GatewayPluginConfig } from '@provon/gateway/settings/schema';
import { guardrailDescriptor } from '@provon/guardrails/catalog';
import type { GatewayRequestSummary } from '@provon/gateway/telemetry/types';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { GatewayServiceRequestInput } from '../../proxy/service-dependencies.js';
import { stateValue } from '../state.js';

const VALUE_REPLACER_STATE = 'gateway.guardrail_value_replacer';
/** Module-level cache so each key version is imported once, not per request. */
const replacerByKey = new Map<string, Promise<SensitiveValueReplacer>>();

export const GUARDRAIL_STATE = {
  /** Bounded execution facts, sampled for repeated incremental passes. */
  checks: 'gateway.guardrail_checks',
  /** All guardrail decisions for this request, in evaluation order. */
  decisions: 'gateway.guardrail_decisions',
  /**
   * Background audit observation tasks registered during the request. The
   * telemetry/settlement stage awaits these (already bounded by checker
   * timeout and segment limits) before reading the decision list; the
   * client response is never held behind them.
   */
  observations: 'gateway.guardrail_observations',
  mode: 'gateway.guardrail_mode',
  /**
   * Upstream usage numbers extracted at the original response stage when an
   * output guardrail replaces the client response with a block. Settlement
   * consumes these numbers instead of parsing the replaced client response;
   * the original body is never stashed.
   */
  blockUsage: 'gateway.guardrail_block_usage',
  /**
   * Checker model context window (tokens) resolved once per request from the
   * tenant runtime snapshot; cached so the output direction does not re-resolve.
   * `null` means no binding window is known (fall back to admin cap).
   */
  checkerContextWindows: 'gateway.guardrail_checker_context_windows',
  /**
   * Project default decision model resolved once per request; model-backed
   * rules without an explicit checker model use it.
   */
  defaultDecisionModel: 'gateway.guardrail_default_decision_model',
  /**
   * Slow LLM input-guard checks that may run in parallel with the upstream call
   * when parallel checks are enabled. Each resolves to whether it blocks.
   */
  slowGateEntries: 'gateway.guardrail_slow_gate_entries',
  /** Abort controller the orchestrator fires when the gate wins with a block. */
  gateAbort: 'gateway.guardrail_gate_abort',
  /**
   * Exchange-local redaction vault shared by the input scanner and the output
   * stream scanner; holds token→value mappings for client-side unmasking.
   */
  redactionVault: 'gateway.guardrail_redaction_vault',
  /**
   * How the slow gate was orchestrated (raced vs barrier + fallback reason),
   * surfaced onto the request SERVER span for latency/alert analysis.
   */
  parallelChecks: 'gateway.guardrail_parallel_checks',
  /**
   * Spans collected from model-review (checker) calls made for this request.
   * They are attached to this request's trace instead of becoming standalone
   * traces, and only when the trace itself is retained.
   */
  modelReviewSpans: 'gateway.guardrail_model_review_spans',
} as const;

export interface GuardrailParallelChecksState {
  raced: boolean;
  barrierReason: 'transform_rule' | 'unprotected_endpoint' | null;
  failOpen: boolean;
}

/** Result of one deferred slow input guard. */
export interface SlowGateResult {
  blocked: boolean;
  decision?: GuardrailDecision;
}

export interface SlowGateEntry {
  source: string;
  promise: Promise<SlowGateResult>;
}

export function appendGuardrailCheck(
  ctx: GatewayPipelineContext,
  record: GuardrailCheckRecord,
): void {
  const list = guardrailChecksOf(ctx);
  // The trace schema caps event lists. Keep execution state bounded too.
  if (
    record.outcome === 'pass' &&
    list.some(
      (item) =>
        item.outcome === 'pass' &&
        item.pluginId === record.pluginId &&
        item.policyId === record.policyId &&
        item.direction === record.direction &&
        item.execution === record.execution,
    )
  )
    return;
  if (list.length < 128)
    list.push({
      ...record,
      location: record.location
        ? { ...record.location, path: record.location.path.slice(0, 512) }
        : undefined,
    });
  ctx.state.set(GUARDRAIL_STATE.checks, list);
}
export function guardrailChecksOf(ctx: GatewayPipelineContext): GuardrailCheckRecord[] {
  return stateValue<GuardrailCheckRecord[]>(ctx, GUARDRAIL_STATE.checks) ?? [];
}

export function appendGuardrailDecision(
  ctx: GatewayPipelineContext,
  decision: GuardrailDecision,
): void {
  const list = stateValue<GuardrailDecision[]>(ctx, GUARDRAIL_STATE.decisions) ?? [];
  list.push(decision);
  ctx.state.set(GUARDRAIL_STATE.decisions, list);
}

export function guardrailDecisionsOf(ctx: GatewayPipelineContext): GuardrailDecision[] {
  return stateValue<GuardrailDecision[]>(ctx, GUARDRAIL_STATE.decisions) ?? [];
}

export function registerGuardrailObservation(
  ctx: GatewayPipelineContext,
  task: Promise<void>,
): void {
  const list = stateValue<Promise<void>[]>(ctx, GUARDRAIL_STATE.observations) ?? [];
  list.push(task);
  ctx.state.set(GUARDRAIL_STATE.observations, list);
}

export function registerSlowGateEntry(ctx: GatewayPipelineContext, entry: SlowGateEntry): void {
  const list = stateValue<SlowGateEntry[]>(ctx, GUARDRAIL_STATE.slowGateEntries) ?? [];
  list.push(entry);
  ctx.state.set(GUARDRAIL_STATE.slowGateEntries, list);
}

export function slowGateEntries(ctx: GatewayPipelineContext): SlowGateEntry[] {
  return stateValue<SlowGateEntry[]>(ctx, GUARDRAIL_STATE.slowGateEntries) ?? [];
}

export function guardrailMode(ctx: GatewayPipelineContext): GatewayRequestSummary['guardrailMode'] {
  return stateValue<GatewayRequestSummary['guardrailMode']>(ctx, GUARDRAIL_STATE.mode) ?? 'off';
}

export function recordGuardrailParallelChecks(
  ctx: GatewayPipelineContext,
  outcome: GuardrailParallelChecksState,
): void {
  ctx.state.set(GUARDRAIL_STATE.parallelChecks, outcome);
}

export function guardrailParallelChecksOf(
  ctx: GatewayPipelineContext,
): GuardrailParallelChecksState | null {
  return stateValue<GuardrailParallelChecksState>(ctx, GUARDRAIL_STATE.parallelChecks) ?? null;
}

/**
 * Lazily creates the one redaction vault for this exchange. Input redaction
 * registers caller-submitted values as restorable; output-side detections reuse
 * the same numbering without becoming restorable.
 */
export function redactionVault(ctx: GatewayPipelineContext): RedactionTokens {
  const existing = stateValue<RedactionTokens | undefined>(ctx, GUARDRAIL_STATE.redactionVault);
  if (existing) return existing;
  const vault = new RedactionTokens();
  ctx.state.set(GUARDRAIL_STATE.redactionVault, vault);
  return vault;
}

/**
 * The guardrail configs in effect for this request, deployment-level first and
 * project-level second — the exact composition the plugins were built from.
 */
export function configuredGuardrailPlugins(
  input: GatewayServiceRequestInput,
  ctx: GatewayPipelineContext,
): readonly GatewayPluginConfig[] {
  const deploymentPlugins = input.opts.plugins ?? [];
  const projectPlugins = ctx.runtimeSnapshot?.plugins ?? [];
  return [
    ...new Map(
      [...deploymentPlugins, ...projectPlugins].map((plugin) => [plugin.id, plugin]),
    ).values(),
  ].filter((plugin) => plugin.enabled && guardrailDescriptor(plugin.id));
}

/**
 * Resolves the deployment keyed-hash replacer for this exchange when at least
 * one data-protection rule selects `redactionMode: 'pseudonymization'`. Fails
 * closed when that mode is selected but no deployment key version is
 * configured, rather than silently emitting placeholder tokens or weak
 * non-deterministic replacements.
 */
export async function valueReplacerFor(
  input: GatewayServiceRequestInput,
  ctx: GatewayPipelineContext,
): Promise<SensitiveValueReplacer | undefined> {
  const plugins = configuredGuardrailPlugins(input, ctx);
  const needsReplacer = requiresPseudonymizationKey(plugins);
  if (!needsReplacer) return undefined;

  const key = input.opts.pseudonymizationKeys?.primary;
  if (!key) {
    throw new Error(
      "guardrail redactionMode 'pseudonymization' requires a deployment pseudonymization key version",
    );
  }

  const cacheKey = `${key.id}:${key.secret}`;
  const cached = stateValue<Promise<SensitiveValueReplacer> | undefined>(ctx, VALUE_REPLACER_STATE);
  if (cached) return cached;
  let factory = replacerByKey.get(cacheKey);
  if (!factory) {
    factory = createKeyedPseudonymizer(key);
    replacerByKey.set(cacheKey, factory);
  }
  ctx.state.set(VALUE_REPLACER_STATE, factory);
  return factory;
}

/**
 * Returns the request-scoped review-span list, creating and storing it on first
 * use. The telemetry settle phase snapshots this reference before late
 * (streaming/background) review appends run; a missing key must not produce an
 * orphan array that later appends never mutate.
 */
export function ensureModelReviewSpans(ctx: GatewayPipelineContext): OTelSpan[] {
  const existing = stateValue<OTelSpan[]>(ctx, GUARDRAIL_STATE.modelReviewSpans);
  if (existing) return existing;
  const list: OTelSpan[] = [];
  ctx.state.set(GUARDRAIL_STATE.modelReviewSpans, list);
  return list;
}

/**
 * Collects spans from one model-review call for attachment to the request
 * trace. The cap is a safety bound; a single exchange normally has one or two
 * checker calls.
 */
export function appendModelReviewSpans(
  ctx: GatewayPipelineContext,
  spans: readonly OTelSpan[],
): void {
  if (spans.length === 0) return;
  const list = ensureModelReviewSpans(ctx);
  for (const span of spans) {
    if (list.length >= 64) break;
    list.push(span);
  }
}

export function modelReviewSpansOf(ctx: GatewayPipelineContext): OTelSpan[] {
  return stateValue<OTelSpan[]>(ctx, GUARDRAIL_STATE.modelReviewSpans) ?? [];
}
