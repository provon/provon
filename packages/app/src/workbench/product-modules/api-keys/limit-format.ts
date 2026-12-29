import type { ProjectApiKeyUsagePolicyView } from '@provon/api/workbench/api-types';
import type {
  GatewayUsageMetric,
  GatewayUsageMode,
  GatewayUsageWindowPolicy,
  ProjectApiKeyUsageScopeType,
} from '@provon/gateway/usage/limits';

export type LimitWindowPolicy = GatewayUsageWindowPolicy;
export type LimitMetric = GatewayUsageMetric;
export type LimitMode = GatewayUsageMode;
export type LimitScopeType = ProjectApiKeyUsageScopeType;
export type ApiKeyLimitPolicyView = ProjectApiKeyUsagePolicyView;

export const limitWindowOptions: { value: LimitWindowPolicy; label: string }[] = [
  { value: 'minute', label: 'Minute' },
  { value: 'hour', label: 'Hour' },
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'quarter', label: 'Quarter' },
  { value: 'year', label: 'Year' },
  { value: 'custom', label: 'Custom' },
  { value: 'lifetime', label: 'Lifetime' },
];

export const limitMetricOptions: { value: LimitMetric; label: string; description: string }[] = [
  { value: 'cost_usd', label: 'Cost', description: 'Block spend after a USD limit.' },
  { value: 'tokens', label: 'Tokens', description: 'Cap estimated and actual token volume.' },
  { value: 'requests', label: 'Requests', description: 'Limit request throughput.' },
];

export const limitModeOptions: { value: LimitMode; label: string }[] = [
  { value: 'budget', label: 'Budget' },
  { value: 'rate_limit', label: 'Rate limit' },
];

export function compatibleLimitModes(metric: LimitMetric): LimitMode[] {
  if (metric === 'requests') return ['rate_limit'];
  if (metric === 'cost_usd') return ['budget'];
  return ['budget', 'rate_limit'];
}

export function defaultModeForMetric(metric: LimitMetric): LimitMode {
  return metric === 'requests' ? 'rate_limit' : 'budget';
}

export function defaultLimitValueForMetric(metric: LimitMetric): number {
  if (metric === 'cost_usd') return 100;
  if (metric === 'tokens') return 100_000;
  return 1_000;
}

export function defaultWindowPolicyFor(_metric: LimitMetric, mode: LimitMode): LimitWindowPolicy {
  return mode === 'rate_limit' ? 'minute' : 'month';
}

export function windowPolicyLabel(policy: LimitWindowPolicy): string {
  return limitWindowOptions.find((option) => option.value === policy)?.label ?? policy;
}

export type CustomWindowUnit = 'minute' | 'hour' | 'day';

export const customWindowUnitOptions: {
  value: CustomWindowUnit;
  label: string;
  seconds: number;
}[] = [
  { value: 'minute', label: 'Minutes', seconds: 60 },
  { value: 'hour', label: 'Hours', seconds: 3600 },
  { value: 'day', label: 'Days', seconds: 86400 },
];

export function splitCustomWindow(totalSeconds: number): { value: number; unit: CustomWindowUnit } {
  const safe = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.round(totalSeconds) : 86400;
  for (const option of [...customWindowUnitOptions].reverse()) {
    if (safe % option.seconds === 0) return { value: safe / option.seconds, unit: option.value };
  }
  return { value: safe, unit: 'minute' };
}

export function customWindowUnitSeconds(unit: CustomWindowUnit): number {
  return customWindowUnitOptions.find((option) => option.value === unit)?.seconds ?? 60;
}

export function limitKindLabel(metric: LimitMetric, mode: LimitMode): string {
  if (metric === 'cost_usd') return 'Cost budget';
  if (metric === 'tokens') return mode === 'rate_limit' ? 'Token rate limit' : 'Token budget';
  return 'Request rate limit';
}

export function limitDisplayName(entry: ApiKeyLimitPolicyView): string {
  const model = entry.policy.model ? ` · ${entry.policy.model}` : '';
  return `${limitKindLabel(entry.policy.metric, entry.policy.mode)}${model}`;
}

export function limitUsagePercent(entry: ApiKeyLimitPolicyView): number {
  if (entry.policy.limitValue <= 0) return 0;
  const committed = entry.usage.usedValue + entry.usage.reservedValue;
  return Math.min(100, Math.max(0, (committed / entry.policy.limitValue) * 100));
}

export function formatLimitValue(metric: LimitMetric, value: number): string {
  if (metric === 'cost_usd') return formatUsd(value);
  const unit = metric === 'tokens' ? 'tokens' : 'req';
  return `${formatInteger(Math.round(value))} ${unit}`;
}

export function formatUsd(value: number): string {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: value >= 10 ? 2 : 4,
  }).format(value);
}

export function formatInteger(value: number): string {
  return new Intl.NumberFormat(undefined).format(value);
}

export function absoluteTime(value: number | null): string {
  return value ? new Date(value).toLocaleString() : '';
}

export function relativeTime(value: number | null, fallback: string): string {
  if (!value) return fallback;
  const deltaMs = Date.now() - value;
  const absMs = Math.abs(deltaMs);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const month = 30 * day;
  const year = 12 * month;
  if (absMs < minute) return 'just now';
  const formatUnit = (unitMs: number, unit: string): string => {
    const count = Math.max(1, Math.round(absMs / unitMs));
    const suffix = count === 1 ? unit : `${unit}s`;
    return deltaMs >= 0 ? `${count} ${suffix} ago` : `in ${count} ${suffix}`;
  };
  if (absMs < hour) return formatUnit(minute, 'minute');
  if (absMs < day) return formatUnit(hour, 'hour');
  if (absMs < month) return formatUnit(day, 'day');
  if (absMs < year) return formatUnit(month, 'month');
  return formatUnit(year, 'year');
}
