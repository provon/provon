import {
  GATEWAY_USAGE_METRICS,
  GATEWAY_USAGE_MODES,
  GATEWAY_USAGE_WINDOW_POLICIES,
  type GatewayUsageMetric,
  type GatewayUsageMode,
  type GatewayUsageWindowPolicy,
} from '@provon/gateway/usage/limits';
import {
  isApiKeyCapability,
  type ApiKeyCapability,
} from '@provon/auth/credentials/api-key-capabilities';
import type { ApiKeyScope } from '@provon/auth/credentials/api-key';
import { WorkspaceValidationError } from '@provon/tenancy/workspace-store';
import {
  nullableStringField,
  numericValue,
  optionalBooleanField,
  optionalStringListField,
  requiredParam,
  requiredStringField,
} from '../session/request-parsing.js';

const GATEWAY_USAGE_WINDOW_POLICY_SET = new Set(GATEWAY_USAGE_WINDOW_POLICIES);
const GATEWAY_USAGE_METRIC_SET = new Set(GATEWAY_USAGE_METRICS);
const GATEWAY_USAGE_MODE_SET = new Set(GATEWAY_USAGE_MODES);

export function createProjectApiKeyInput(body: Record<string, unknown>): {
  name: string | null;
  capabilities?: readonly ApiKeyCapability[];
  scope?: ApiKeyScope;
  projectId?: string | null;
} {
  const rawCapabilities = body['capabilities'];
  if (
    Array.isArray(rawCapabilities) &&
    rawCapabilities.some((capability) => typeof capability !== 'string')
  ) {
    throw new WorkspaceValidationError('capabilities must contain only strings');
  }
  const capabilities = optionalStringListField(body, 'capabilities');
  if (capabilities?.some((capability) => !isApiKeyCapability(capability))) {
    throw new WorkspaceValidationError('capabilities contains an invalid API key capability');
  }
  let scope: ApiKeyScope | undefined;
  if (body['scope'] !== undefined) {
    if (body['scope'] !== 'org' && body['scope'] !== 'project') {
      throw new WorkspaceValidationError('scope must be one of: org, project');
    }
    scope = body['scope'];
  }
  const rawProjectId = body['projectId'];
  let projectId: string | null | undefined;
  if (rawProjectId !== undefined) {
    if (rawProjectId !== null && typeof rawProjectId !== 'string') {
      throw new WorkspaceValidationError('projectId must be a string or null');
    }
    projectId =
      typeof rawProjectId === 'string' && rawProjectId.trim() ? rawProjectId.trim() : null;
  }
  const resolvedScope = scope ?? 'org';
  if (resolvedScope === 'project' && !projectId) {
    throw new WorkspaceValidationError('Project-scoped API keys require a projectId');
  }
  return {
    name: nullableStringField(body, 'name'),
    ...(capabilities ? { capabilities: capabilities as ApiKeyCapability[] } : {}),
    ...(scope ? { scope } : {}),
    ...(projectId !== undefined ? { projectId } : {}),
  };
}

export function createApiKeyUsagePolicyInput(
  body: Record<string, unknown>,
  keyId: string,
): {
  keyId: string;
  enabled?: boolean;
  model?: string | null;
  metric: GatewayUsageMetric;
  mode: GatewayUsageMode;
  limitValue: number;
  windowPolicy: GatewayUsageWindowPolicy;
  customWindowSeconds?: number | null;
} {
  const windowPolicy = usageWindowPolicyField(body, 'windowPolicy');
  const input: {
    keyId: string;
    enabled?: boolean;
    model?: string | null;
    metric: GatewayUsageMetric;
    mode: GatewayUsageMode;
    limitValue: number;
    windowPolicy: GatewayUsageWindowPolicy;
    customWindowSeconds?: number | null;
  } = {
    keyId: requiredParam(keyId, 'keyId'),
    metric: usageMetricField(body, 'metric'),
    mode: usageModeField(body, 'mode'),
    limitValue: apiKeyUsagePolicyLimitValue(body, 'limitValue'),
    windowPolicy,
  };
  const enabled = optionalBooleanField(body, 'enabled');
  if (enabled !== undefined) input.enabled = enabled;
  const model = apiKeyUsagePolicyModel(body);
  if (model !== undefined) input.model = model;
  input.customWindowSeconds = apiKeyUsagePolicyCustomWindowSeconds(
    body,
    'customWindowSeconds',
    windowPolicy,
  );
  return input;
}

export function updateApiKeyUsagePolicyInput(
  body: Record<string, unknown>,
  keyId: string,
  policyId: string,
): {
  keyId: string;
  policyId: string;
  enabled?: boolean;
  limitValue?: number;
  windowPolicy?: GatewayUsageWindowPolicy;
  customWindowSeconds?: number | null;
} {
  const input: {
    keyId: string;
    policyId: string;
    enabled?: boolean;
    limitValue?: number;
    windowPolicy?: GatewayUsageWindowPolicy;
    customWindowSeconds?: number | null;
  } = {
    keyId: requiredParam(keyId, 'keyId'),
    policyId: requiredParam(policyId, 'policyId'),
  };
  const enabled = optionalBooleanField(body, 'enabled');
  if (enabled !== undefined) input.enabled = enabled;
  if ('limitValue' in body) {
    input.limitValue = apiKeyUsagePolicyLimitValue(body, 'limitValue');
  }
  const windowPolicy = optionalUsageWindowPolicyField(body, 'windowPolicy');
  if (windowPolicy !== undefined) input.windowPolicy = windowPolicy;
  const customWindowSeconds = apiKeyUsagePolicyCustomWindowSeconds(
    body,
    'customWindowSeconds',
    windowPolicy,
  );
  if (customWindowSeconds !== undefined) input.customWindowSeconds = customWindowSeconds;
  return input;
}

function apiKeyUsagePolicyLimitValue(body: Record<string, unknown>, field: string): number {
  const value = numericValue(body[field]);
  if (value === null || value <= 0) {
    throw new WorkspaceValidationError('Limit must be greater than zero');
  }
  return value;
}

function apiKeyUsagePolicyCustomWindowSeconds(
  body: Record<string, unknown>,
  field: string,
  windowPolicy?: GatewayUsageWindowPolicy,
): number | null | undefined {
  if (windowPolicy && windowPolicy !== 'custom') return null;
  if (!(field in body) || body[field] === null) {
    if (windowPolicy === 'custom') {
      throw new WorkspaceValidationError('Custom period must be a positive number of seconds');
    }
    return body[field] === null ? null : undefined;
  }
  const value = numericValue(body[field]);
  if (value === null || !Number.isInteger(value) || value <= 0) {
    throw new WorkspaceValidationError('Custom period must be a positive number of seconds');
  }
  return value;
}

function apiKeyUsagePolicyModel(body: Record<string, unknown>): string | undefined {
  if (!('model' in body)) return undefined;
  const model = nullableStringField(body, 'model');
  const normalizedModel = model?.trim() ?? '';
  if (!normalizedModel) {
    throw new WorkspaceValidationError('Model is required for model-specific limits');
  }
  return normalizedModel;
}

function usageWindowPolicyField(
  body: Record<string, unknown>,
  field: string,
): GatewayUsageWindowPolicy {
  const policy = requiredStringField(body, field);
  if (GATEWAY_USAGE_WINDOW_POLICY_SET.has(policy as GatewayUsageWindowPolicy)) {
    return policy as GatewayUsageWindowPolicy;
  }
  throw new WorkspaceValidationError(`${field} is invalid`);
}

function optionalUsageWindowPolicyField(
  body: Record<string, unknown>,
  field: string,
): GatewayUsageWindowPolicy | undefined {
  if (!(field in body)) return undefined;
  return usageWindowPolicyField(body, field);
}

function usageMetricField(body: Record<string, unknown>, field: string): GatewayUsageMetric {
  const metric = requiredStringField(body, field);
  if (GATEWAY_USAGE_METRIC_SET.has(metric as GatewayUsageMetric)) {
    return metric as GatewayUsageMetric;
  }
  throw new WorkspaceValidationError(`${field} is invalid`);
}

function usageModeField(body: Record<string, unknown>, field: string): GatewayUsageMode {
  const mode = requiredStringField(body, field);
  if (GATEWAY_USAGE_MODE_SET.has(mode as GatewayUsageMode)) return mode as GatewayUsageMode;
  throw new WorkspaceValidationError(`${field} is invalid`);
}
