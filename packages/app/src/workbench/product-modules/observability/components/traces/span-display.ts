import type { JsonValue, OTelSpan } from '@provon/telemetry-schema';
import { formatMoney } from '$lib/utils/format';

export interface SpanUsageInfo {
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
  cacheCreationInputTokens: number | null;
  cacheReadInputTokens: number | null;
  totalTokens: number | null;
  inputCostUsd: number | null;
  outputCostUsd: number | null;
  reasoningOutputCostUsd: number | null;
  cacheCreationInputCostUsd: number | null;
  cacheReadInputCostUsd: number | null;
  costUsd: number | null;
  tokenTitle: string;
  costTitle: string;
}

export interface SpanUsageBreakdownRow {
  id: 'input' | 'cache-write' | 'cache-read' | 'output' | 'reasoning' | 'total';
  label: string;
  nested: boolean;
  percentage: number | null;
  tokens: number | null;
  costUsd: number | null;
}

export function spanUsageInfo(span: OTelSpan): SpanUsageInfo {
  const inputTokens =
    finiteNumber(span.gen_ai?.usage.input_tokens) ??
    spanNumberAttributeValue(span, [
      'gen_ai.usage.input_tokens',
      'llm.usage.prompt_tokens',
      'usage.input_tokens',
    ]);
  const outputTokens =
    finiteNumber(span.gen_ai?.usage.output_tokens) ??
    spanNumberAttributeValue(span, [
      'gen_ai.usage.output_tokens',
      'llm.usage.completion_tokens',
      'usage.output_tokens',
    ]);
  const reasoningOutputTokens =
    finiteNumber(span.gen_ai?.usage.reasoning_output_tokens) ??
    spanNumberAttributeValue(span, [
      'gen_ai.usage.reasoning.output_tokens',
      'usage.reasoning_output_tokens',
    ]);
  const cacheCreationInputTokens =
    finiteNumber(span.gen_ai?.usage.cache_creation_input_tokens) ??
    spanNumberAttributeValue(span, [
      'gen_ai.usage.cache_creation.input_tokens',
      'usage.cache_creation_input_tokens',
    ]);
  const cacheReadInputTokens =
    finiteNumber(span.gen_ai?.usage.cache_read_input_tokens) ??
    spanNumberAttributeValue(span, [
      'gen_ai.usage.cache_read.input_tokens',
      'usage.cache_read_input_tokens',
    ]);
  const inputCostUsd =
    finiteNumber(span.gen_ai?.cost.input_cost_usd) ??
    spanNumberAttributeValue(span, [
      'gen_ai.cost.input.usd',
      'gen_ai.usage.cost.input',
      'gen_ai.cost.input',
    ]);
  const outputCostUsd =
    finiteNumber(span.gen_ai?.cost.output_cost_usd) ??
    spanNumberAttributeValue(span, [
      'gen_ai.cost.output.usd',
      'gen_ai.usage.cost.output',
      'gen_ai.cost.output',
    ]);
  const reasoningOutputCostUsd =
    finiteNumber(span.gen_ai?.cost.reasoning_output_cost_usd) ??
    spanNumberAttributeValue(span, [
      'gen_ai.cost.reasoning_output.usd',
      'gen_ai.usage.cost.reasoning_output',
      'gen_ai.cost.reasoning_output',
    ]);
  const cacheCreationInputCostUsd =
    finiteNumber(span.gen_ai?.cost.cache_creation_input_cost_usd) ??
    spanNumberAttributeValue(span, [
      'gen_ai.cost.cache_creation.input.usd',
      'gen_ai.usage.cost.cache_creation_input',
      'gen_ai.cost.cache_creation_input',
    ]);
  const cacheReadInputCostUsd =
    finiteNumber(span.gen_ai?.cost.cache_read_input_cost_usd) ??
    spanNumberAttributeValue(span, [
      'gen_ai.cost.cache_read.input.usd',
      'gen_ai.usage.cost.cache_read_input',
      'gen_ai.cost.cache_read_input',
    ]);
  const attributedCosts = [
    inputCostUsd,
    outputCostUsd,
    reasoningOutputCostUsd,
    cacheCreationInputCostUsd,
    cacheReadInputCostUsd,
  ];
  const explicitCostUsd =
    finiteNumber(span.gen_ai?.cost.total_cost_usd) ??
    spanNumberAttributeValue(span, [
      'gen_ai.cost.total.usd',
      'gen_ai.cost.total_cost_usd',
      'gen_ai.usage.cost.total',
      'gen_ai.cost.total',
      'cost.total_cost_usd',
      'total_cost_usd',
      'cost_usd',
    ]);
  const costUsd = explicitCostUsd ?? sumPresent(attributedCosts);
  const totalTokens =
    inputTokens === null && outputTokens === null ? null : (inputTokens ?? 0) + (outputTokens ?? 0);

  const tokenParts = [
    inputTokens !== null ? `${inputTokens.toLocaleString()} input` : null,
    outputTokens !== null ? `${outputTokens.toLocaleString()} output` : null,
    reasoningOutputTokens !== null ? `${reasoningOutputTokens.toLocaleString()} reasoning` : null,
    cacheCreationInputTokens !== null
      ? `${cacheCreationInputTokens.toLocaleString()} cache write`
      : null,
    cacheReadInputTokens !== null ? `${cacheReadInputTokens.toLocaleString()} cache read` : null,
  ].filter(Boolean);

  return {
    inputTokens,
    outputTokens,
    reasoningOutputTokens,
    cacheCreationInputTokens,
    cacheReadInputTokens,
    totalTokens,
    inputCostUsd,
    outputCostUsd,
    reasoningOutputCostUsd,
    cacheCreationInputCostUsd,
    cacheReadInputCostUsd,
    costUsd,
    tokenTitle: tokenParts.length > 0 ? tokenParts.join(' · ') : 'No token usage recorded',
    costTitle: costUsd === null ? 'No cost recorded' : `${formatMoney(costUsd)} total cost`,
  };
}

export function emptyUsageInfo(): SpanUsageInfo {
  return {
    inputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    cacheCreationInputTokens: null,
    cacheReadInputTokens: null,
    totalTokens: null,
    inputCostUsd: null,
    outputCostUsd: null,
    reasoningOutputCostUsd: null,
    cacheCreationInputCostUsd: null,
    cacheReadInputCostUsd: null,
    costUsd: null,
    tokenTitle: 'No token usage recorded',
    costTitle: 'No cost recorded',
  };
}

export function spanUsageBreakdownRows(usage: SpanUsageInfo): SpanUsageBreakdownRow[] {
  const rows: SpanUsageBreakdownRow[] = [];
  const hasInput =
    usage.inputTokens !== null ||
    usage.inputCostUsd !== null ||
    usage.cacheCreationInputTokens !== null ||
    usage.cacheCreationInputCostUsd !== null ||
    usage.cacheReadInputTokens !== null ||
    usage.cacheReadInputCostUsd !== null;
  const hasOutput =
    usage.outputTokens !== null ||
    usage.outputCostUsd !== null ||
    usage.reasoningOutputTokens !== null ||
    usage.reasoningOutputCostUsd !== null;

  if (hasInput) {
    rows.push({
      id: 'input',
      label: 'Input',
      nested: false,
      percentage: usagePercentage(usage.inputTokens, usage.totalTokens),
      tokens: usage.inputTokens,
      costUsd: usage.inputCostUsd,
    });
  }
  if (usage.cacheCreationInputTokens !== null || usage.cacheCreationInputCostUsd !== null) {
    rows.push({
      id: 'cache-write',
      label: 'Cache write',
      nested: true,
      percentage: null,
      tokens: usage.cacheCreationInputTokens,
      costUsd: usage.cacheCreationInputCostUsd,
    });
  }
  if (usage.cacheReadInputTokens !== null || usage.cacheReadInputCostUsd !== null) {
    rows.push({
      id: 'cache-read',
      label: 'Cache read',
      nested: true,
      percentage: null,
      tokens: usage.cacheReadInputTokens,
      costUsd: usage.cacheReadInputCostUsd,
    });
  }
  if (hasOutput) {
    rows.push({
      id: 'output',
      label: 'Output',
      nested: false,
      percentage: usagePercentage(usage.outputTokens, usage.totalTokens),
      tokens: usage.outputTokens,
      costUsd: usage.outputCostUsd,
    });
  }
  if (usage.reasoningOutputTokens !== null || usage.reasoningOutputCostUsd !== null) {
    rows.push({
      id: 'reasoning',
      label: 'Reasoning',
      nested: true,
      percentage: null,
      tokens: usage.reasoningOutputTokens,
      costUsd: usage.reasoningOutputCostUsd,
    });
  }
  if (rows.length > 0 || usage.totalTokens !== null || usage.costUsd !== null) {
    rows.push({
      id: 'total',
      label: 'Total',
      nested: false,
      percentage: usage.totalTokens === null ? null : 100,
      tokens: usage.totalTokens,
      costUsd: usage.costUsd,
    });
  }
  return rows;
}

export function formatTokenCount(value: number | null): string {
  if (value === null) return '—';
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}m`;
  }
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(value);
}

export function formatCostCompact(value: number): string {
  if (value === 0) return '$0';
  if (value < 0.01) return '<$0.01';
  return formatMoney(value);
}

export function spanDuration(span: Pick<OTelSpan, 'start_ms' | 'end_ms'>): string {
  const ms = Math.max(0, span.end_ms - span.start_ms);
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms.toFixed(2)}ms`;
}

function usagePercentage(value: number | null, total: number | null): number | null {
  if (value === null || total === null || total <= 0) return null;
  return Math.round((value / total) * 100);
}

function spanNumberAttributeValue(span: OTelSpan, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = finiteNumber(span.attributes[key]);
    if (value !== null) return value;
  }
  return null;
}

function finiteNumber(value: JsonValue | unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function sumPresent(values: Array<number | null>): number | null {
  const present = values.filter((value): value is number => value !== null);
  return present.length > 0 ? present.reduce((sum, value) => sum + value, 0) : null;
}
