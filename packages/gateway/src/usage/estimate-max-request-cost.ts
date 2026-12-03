import type { JsonValue } from '@provon/telemetry-schema';
import { calculateModelCost } from '@provon/model-pricing/service';
import type { ModelPrice } from '@provon/model-pricing/types';
import { extractRequestMetadata, type GatewayBodyMetadata } from '../request/metadata.js';

const DEFAULT_MAX_OUTPUT_TOKENS = 4096;
const DEFAULT_SAFETY_MULTIPLIER = 1.2;
const DEFAULT_MIN_ESTIMATE_USD = 0.000001;

export interface EstimateMaxRequestCostInput {
  requestBodyText: string;
  requestMetadata?: GatewayBodyMetadata;
  providerName?: string | null;
  requestModel?: string | null;
  defaultMaxEscrowUsd?: number;
  defaultMaxOutputTokens?: number;
  safetyMultiplier?: number;
}

export interface EstimateMaxRequestCostResult {
  estimatedCostUsd: number;
  pricingSource: 'default' | 'fallback';
  details: {
    provider: string | null;
    model: string | null;
    estimatedInputTokens: number;
    maxOutputTokens: number;
    safetyMultiplier: number;
    fallbackUsd: number;
  };
}

export function estimateMaxRequestCost(
  input: EstimateMaxRequestCostInput,
  opts: { models?: readonly ModelPrice[] } = {},
): EstimateMaxRequestCostResult {
  const metadata = input.requestMetadata ?? extractRequestMetadata(input.requestBodyText);
  const model = input.requestModel ?? metadata.requestModel ?? null;
  const safetyMultiplier = positiveNumber(input.safetyMultiplier) ?? DEFAULT_SAFETY_MULTIPLIER;
  const fallbackUsd = positiveNumber(input.defaultMaxEscrowUsd) ?? 1;
  const maxOutputTokens =
    positiveInteger(metadata.requestGenAI?.maxTokens) ??
    positiveInteger(input.defaultMaxOutputTokens) ??
    DEFAULT_MAX_OUTPUT_TOKENS;
  const estimatedInputTokens = estimateInputTokens(metadata.requestGenAI?.inputMessages);

  if (!model) {
    return fallbackEstimate({
      provider: input.providerName ?? null,
      model,
      estimatedInputTokens,
      maxOutputTokens,
      safetyMultiplier,
      fallbackUsd,
    });
  }

  const cost = calculateModelCost(
    {
      providerId: input.providerName ?? null,
      requestModel: model,
      usage: {
        input_tokens: estimatedInputTokens,
        output_tokens: maxOutputTokens,
        reasoning_output_tokens: maxOutputTokens,
        cache_creation_input_tokens: null,
        cache_read_input_tokens: null,
      },
    },
    opts,
  );
  const estimated = positiveNumber(cost.total_cost_usd);
  if (!estimated) {
    return fallbackEstimate({
      provider: input.providerName ?? null,
      model,
      estimatedInputTokens,
      maxOutputTokens,
      safetyMultiplier,
      fallbackUsd,
    });
  }

  return {
    estimatedCostUsd: roundUsd(Math.max(DEFAULT_MIN_ESTIMATE_USD, estimated * safetyMultiplier)),
    pricingSource: 'default',
    details: {
      provider: input.providerName ?? null,
      model,
      estimatedInputTokens,
      maxOutputTokens,
      safetyMultiplier,
      fallbackUsd,
    },
  };
}

function fallbackEstimate(
  input: EstimateMaxRequestCostResult['details'],
): EstimateMaxRequestCostResult {
  return {
    estimatedCostUsd: roundUsd(input.fallbackUsd),
    pricingSource: 'fallback',
    details: input,
  };
}

function estimateInputTokens(value: JsonValue | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return Math.max(1, Math.ceil(estimatedTextLength(value) / 4));
}

function estimatedTextLength(value: JsonValue): number {
  if (typeof value === 'string') return value.length;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).length;
  if (value === null) return 0;
  if (Array.isArray(value)) {
    return value.reduce<number>((sum, item) => sum + estimatedTextLength(item), 0);
  }
  return Object.values(value).reduce<number>((sum, item) => sum + estimatedTextLength(item), 0);
}

function positiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function positiveInteger(value: unknown): number | null {
  return Number.isInteger(value) && Number(value) > 0 ? Number(value) : null;
}

function roundUsd(value: number): number {
  return Number(value.toFixed(12));
}
