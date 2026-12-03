export interface GatewayFallbackStatusRange {
  from: number;
  to: number;
}

export interface GatewayFallbackPolicy {
  enabled: boolean;
  statusCodes?: number[];
  statusRanges?: GatewayFallbackStatusRange[];
  networkErrors?: boolean;
}

export function shouldFallbackOnNetworkError(policy: GatewayFallbackPolicy | undefined): boolean {
  const normalized = normalizedFallbackPolicy(policy);
  return normalized.enabled && normalized.networkErrors;
}

export function shouldFallbackOnStatus(
  policy: GatewayFallbackPolicy | undefined,
  status: number,
): boolean {
  const normalized = normalizedFallbackPolicy(policy);
  if (!normalized.enabled) return false;
  if (normalized.statusCodes.includes(status)) return true;
  return normalized.statusRanges.some((range) => status >= range.from && status <= range.to);
}

function normalizedFallbackPolicy(policy: GatewayFallbackPolicy | undefined): {
  enabled: boolean;
  statusCodes: number[];
  statusRanges: Array<{ from: number; to: number }>;
  networkErrors: boolean;
} {
  return {
    enabled: policy?.enabled ?? true,
    statusCodes: policy?.statusCodes ?? [429],
    statusRanges: policy?.statusRanges ?? [{ from: 500, to: 599 }],
    networkErrors: policy?.networkErrors ?? true,
  };
}
