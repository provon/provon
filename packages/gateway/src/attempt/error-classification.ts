import type { GatewayTargetAvailability } from '../routing/target-state.js';
import { parseRetryAfterMs } from '../http/retry-after.js';
import { parseJsonRecord as parseJsonObject, recordValue as asRecord } from '../http/json.js';

export type GatewayErrorSource = 'provider' | 'gateway' | 'policy' | 'network';

export type GatewayErrorCategory =
  | 'auth_invalid'
  | 'permission_denied'
  | 'quota_exhausted'
  | 'billing_unavailable'
  | 'rate_limited'
  | 'endpoint_not_found'
  | 'model_not_found'
  | 'model_unavailable'
  | 'context_length_exceeded'
  | 'invalid_request'
  | 'content_policy'
  | 'upstream_timeout'
  | 'upstream_overloaded'
  | 'upstream_server_error'
  | 'network_error'
  | 'gateway_policy_blocked'
  | 'usage_limit_exceeded'
  | 'unknown';

export type GatewayErrorScope = 'credential' | 'target' | 'request' | 'project' | 'none';

export type GatewayErrorClassificationConfidence = 'high' | 'medium' | 'low';

export interface GatewayErrorClassification {
  source: GatewayErrorSource;
  category: GatewayErrorCategory;
  code: string;
  provider: string;
  status: number | null;
  providerCode: string | null;
  providerType: string | null;
  retryable: boolean;
  fallback: boolean;
  targetAvailability: GatewayTargetAvailability | null;
  targetScope: GatewayErrorScope;
  ttlMs: number | null;
  confidence: GatewayErrorClassificationConfidence;
}

export interface ClassifyProviderErrorInput {
  provider: string;
  status: number;
  bodyText: string;
  headers?: Headers | null;
  nowMs?: number;
}

export interface ClassifyNetworkErrorInput {
  provider: string;
  message?: string | null;
}

interface ProviderErrorFields {
  code: string | null;
  type: string | null;
  message: string | null;
  statusName: string | null;
}

const RATE_LIMIT_TTL_MS = 60_000;
const EXHAUSTED_TTL_MS = 5 * 60_000;
const INVALID_TTL_MS = 60 * 60_000;
const QUARANTINE_TTL_MS = 30_000;

const AUTH_INVALID_PATTERNS = [
  'invalid_api_key',
  'invalid api key',
  'incorrect api key',
  'api key not valid',
  'api key expired',
  'api_key_invalid',
  'unauthenticated',
  'authentication_error',
  'auth error',
  'invalid x-api-key',
];

const PERMISSION_PATTERNS = [
  'permission_error',
  'permission denied',
  'permission_denied',
  'forbidden',
  'access_denied',
  'account_deactivated',
  'organization has been disabled',
  'organization has been restricted',
  'your access was terminated',
];

// Free-text quota/billing-exhaustion phrases, matched case-insensitively.
// Non-English locales explicitly covered: zh (Simplified Chinese), es, fr, ja,
// ko, de, layered on top of the pre-existing English patterns. This list is
// deliberately not exhaustive (e.g. ar/pt/ru are absent); extend it per observed
// provider output rather than claiming broad coverage. The added entries are
// specific phrases; the legacy English bare tokens 'credit'/'balance' predate
// this comment. The adjacent test file pins one positive case per declared
// locale, both zh phrases, and rate-limit negatives.
const QUOTA_PATTERNS = [
  // English (and provider error codes)
  'insufficient_quota',
  'quota_exceeded',
  'exceeded your current quota',
  'billing_hard_limit',
  'billing_not_active',
  'credit balance is too low',
  'credit',
  'balance',
  'exhausted',
  // Chinese (zh): account in arrears / balance shortfall
  '已欠费',
  '余额不足',
  // Spanish (es)
  'cuota agotada',
  'cuota excedida',
  'crédito insuficiente',
  'saldo insuficiente',
  // French (fr)
  'quota épuisé',
  'crédit insuffisant',
  // Japanese (ja)
  '残高不足',
  'クォータを超え',
  '使用量の上限に達し',
  // Korean (ko)
  '할당량을 초과',
  '잔액이 부족',
  // German (de)
  'kontingent erschöpft',
  'guthaben reicht nicht aus',
];

const RATE_LIMIT_PATTERNS = [
  'rate_limit',
  'rate limit',
  'rate_limited',
  'too_many_requests',
  'too many requests',
  'resource_exhausted',
];

const CONTEXT_LENGTH_PATTERNS = [
  'context_length_exceeded',
  'maximum context length',
  'context window',
  'too many tokens',
  'token limit',
  'max tokens',
];

const MODEL_NOT_FOUND_CODES = ['model_not_found'];
const MODEL_NOT_FOUND_MESSAGE_PATTERNS = [
  /\b(?:unknown|invalid|missing|nonexistent)\s+(?:requested\s+)?models?\b/,
  /\bno such models?\b/,
];
const MODEL_ENTITY_PATTERN = /\bmodels?\b/g;
const MISSING_CONDITION_PATTERN = /\b(?:not found|does not exist|missing)\b/;
const COMPETING_RESOURCE_PATTERN = /\b(?:endpoint|route|path|provider|credential|api[ _-]?key)\b/;
const MODEL_MISSING_RELATION_MAX_CHARS = 160;

const MODEL_UNAVAILABLE_PATTERNS = [
  'model_unavailable',
  'model is unavailable',
  'model currently unavailable',
  'unsupported model',
  'does not support model',
];

const CONTENT_POLICY_PATTERNS = [
  'content_policy',
  'content policy',
  'policy_violation',
  'safety',
  'blocked by',
  'blocked due to',
  'violation of our policies',
];

const OVERLOADED_PATTERNS = [
  'overloaded',
  'overloaded_error',
  'server overloaded',
  'capacity',
  'temporarily unavailable',
  'service unavailable',
];

const TIMEOUT_PATTERNS = ['timeout', 'timed out', 'deadline exceeded', 'gateway timeout'];

export function classifyProviderError(
  input: ClassifyProviderErrorInput,
): GatewayErrorClassification | null {
  if (input.status < 400) return null;

  const provider = normalizeProvider(input.provider);
  const fields = extractProviderErrorFields(input.bodyText);
  const signal = normalizedSignal(fields);
  const statusName = fields.statusName?.toLowerCase() ?? null;

  if (matches(signal, CONTENT_POLICY_PATTERNS) && !isAccountPolicyFailure(signal)) {
    return classification(input, fields, 'content_policy', {
      fallback: false,
      targetAvailability: null,
      targetScope: 'request',
      confidence: signal ? 'high' : 'medium',
    });
  }

  if (matches(signal, CONTEXT_LENGTH_PATTERNS)) {
    return classification(input, fields, 'context_length_exceeded', {
      fallback: false,
      targetAvailability: null,
      targetScope: 'request',
      confidence: 'high',
    });
  }

  if (isModelNotFoundSignal(signal)) {
    return classification(input, fields, 'model_not_found', {
      fallback: false,
      targetAvailability: null,
      targetScope: 'request',
      confidence: 'high',
    });
  }

  if (input.status === 404) {
    return classification(input, fields, 'endpoint_not_found', {
      fallback: false,
      targetAvailability: null,
      targetScope: 'request',
      confidence: 'medium',
    });
  }

  if (matches(signal, MODEL_UNAVAILABLE_PATTERNS)) {
    return classification(input, fields, 'model_unavailable', {
      retryable: false,
      fallback: true,
      targetAvailability: null,
      targetScope: 'request',
      confidence: 'high',
    });
  }

  if (input.status === 401 || matches(signal, AUTH_INVALID_PATTERNS)) {
    return classification(input, fields, 'auth_invalid', {
      targetAvailability: 'invalid',
      targetScope: 'credential',
      ttlMs: INVALID_TTL_MS,
      // Repeating this branch's own condition here would make 'medium'
      // unreachable: a 401 is decisive evidence, and so is a provider that names
      // the failure in its own error code or type. A match found only in free
      // text is weaker, exactly as in the quota and rate-limit branches.
      confidence:
        input.status === 401 || fields.code !== null || fields.type !== null ? 'high' : 'medium',
    });
  }

  if (input.status === 402 || quotaLike(signal, statusName)) {
    return classification(input, fields, 'quota_exhausted', {
      targetAvailability: 'exhausted',
      targetScope: 'credential',
      ttlMs: EXHAUSTED_TTL_MS,
      confidence: input.status === 402 || fields.code || fields.type ? 'high' : 'medium',
    });
  }

  if (input.status === 429 || rateLimitLike(signal, statusName)) {
    return classification(input, fields, 'rate_limited', {
      retryable: true,
      targetAvailability: 'rate_limited',
      targetScope: 'credential',
      ttlMs: parseRetryAfterMs(input.headers ?? null, input.nowMs) ?? RATE_LIMIT_TTL_MS,
      confidence: input.status === 429 || fields.code || fields.type ? 'high' : 'medium',
    });
  }

  if (input.status === 403 || matches(signal, PERMISSION_PATTERNS)) {
    return classification(input, fields, 'permission_denied', {
      targetAvailability: modelPermissionFailure(signal) ? null : 'invalid',
      targetScope: modelPermissionFailure(signal) ? 'request' : 'credential',
      ttlMs: modelPermissionFailure(signal) ? null : INVALID_TTL_MS,
      fallback: !modelPermissionFailure(signal),
      confidence: input.status === 403 || fields.code || fields.type ? 'high' : 'medium',
    });
  }

  if (input.status === 408 || input.status === 504 || matches(signal, TIMEOUT_PATTERNS)) {
    return classification(input, fields, 'upstream_timeout', {
      retryable: true,
      targetAvailability: 'quarantined',
      targetScope: 'target',
      ttlMs: QUARANTINE_TTL_MS,
      confidence: input.status === 408 || input.status === 504 ? 'high' : 'medium',
    });
  }

  if (input.status === 503 || input.status === 529 || matches(signal, OVERLOADED_PATTERNS)) {
    return classification(input, fields, 'upstream_overloaded', {
      retryable: true,
      targetAvailability: 'quarantined',
      targetScope: 'target',
      ttlMs: QUARANTINE_TTL_MS,
      confidence: input.status === 503 || input.status === 529 ? 'high' : 'medium',
    });
  }

  if (input.status >= 500) {
    return classification(input, fields, 'upstream_server_error', {
      retryable: true,
      targetAvailability: 'quarantined',
      targetScope: 'target',
      ttlMs: QUARANTINE_TTL_MS,
      confidence: 'high',
    });
  }

  if (input.status === 400 || invalidRequestLike(signal, statusName)) {
    return classification(input, fields, 'invalid_request', {
      fallback: false,
      targetAvailability: null,
      targetScope: 'request',
      confidence: input.status === 400 || fields.code || fields.type ? 'high' : 'medium',
    });
  }

  return classification({ ...input, provider }, fields, 'unknown', {
    fallback: false,
    targetAvailability: null,
    targetScope: 'none',
    confidence: 'low',
  });
}

export function classifyNetworkError(input: ClassifyNetworkErrorInput): GatewayErrorClassification {
  const message = input.message?.toLowerCase() ?? '';
  const category: GatewayErrorCategory = matches(message, TIMEOUT_PATTERNS)
    ? 'upstream_timeout'
    : 'network_error';
  return classification(
    {
      provider: input.provider,
      status: 0,
      bodyText: '',
    },
    {
      code: null,
      type: null,
      message: input.message ?? null,
      statusName: null,
    },
    category,
    {
      source: 'network',
      retryable: true,
      fallback: true,
      targetAvailability: 'quarantined',
      targetScope: 'target',
      ttlMs: QUARANTINE_TTL_MS,
      confidence: category === 'upstream_timeout' ? 'medium' : 'high',
      status: null,
    },
  );
}

function classification(
  input: ClassifyProviderErrorInput,
  fields: ProviderErrorFields,
  category: GatewayErrorCategory,
  opts: {
    source?: GatewayErrorSource;
    retryable?: boolean;
    fallback?: boolean;
    targetAvailability?: GatewayTargetAvailability | null;
    targetScope?: GatewayErrorScope;
    ttlMs?: number | null;
    confidence?: GatewayErrorClassificationConfidence;
    status?: number | null;
  } = {},
): GatewayErrorClassification {
  const source = opts.source ?? 'provider';
  return {
    source,
    category,
    code: `${source}.${category}`,
    provider: normalizeProvider(input.provider),
    status: opts.status ?? input.status,
    providerCode: fields.code,
    providerType: fields.type ?? fields.statusName,
    retryable: opts.retryable ?? retryableByCategory(category),
    fallback: opts.fallback ?? fallbackByCategory(category),
    targetAvailability: opts.targetAvailability ?? targetAvailabilityByCategory(category),
    targetScope: opts.targetScope ?? targetScopeByCategory(category),
    ttlMs: opts.ttlMs ?? ttlByCategory(category),
    confidence: opts.confidence ?? 'medium',
  };
}

function extractProviderErrorFields(bodyText: string): ProviderErrorFields {
  const body = parseJsonObject(bodyText);
  const error = asRecord(body?.['error']) ?? asRecord(body);
  const nested = asRecord(error?.['innererror']) ?? asRecord(error?.['innerError']);
  const code =
    stringValue(error?.['code']) ??
    stringValue(error?.['error_code']) ??
    stringValue(error?.['status']) ??
    stringValue(nested?.['code']);
  return {
    code,
    type:
      stringValue(error?.['type']) ??
      stringValue(error?.['error_type']) ??
      stringValue(body?.['type']),
    message:
      stringValue(error?.['message']) ??
      stringValue(body?.['message']) ??
      stringValue(body?.['msg']) ??
      stringValue(body?.['error']),
    statusName: stringValue(error?.['status']),
  };
}

function normalizedSignal(fields: ProviderErrorFields): string {
  return [fields.code, fields.type, fields.statusName, fields.message]
    .filter((value): value is string => Boolean(value))
    .join(' ')
    .toLowerCase();
}

function quotaLike(signal: string, statusName: string | null): boolean {
  return (
    matches(signal, QUOTA_PATTERNS) ||
    (statusName === 'resource_exhausted' && matches(signal, ['quota', 'billing', 'credit']))
  );
}

function rateLimitLike(signal: string, statusName: string | null): boolean {
  return (
    matches(signal, RATE_LIMIT_PATTERNS) ||
    (statusName === 'resource_exhausted' && !quotaLike(signal, statusName))
  );
}

function invalidRequestLike(signal: string, statusName: string | null): boolean {
  return (
    matches(signal, ['invalid_request', 'invalid_request_error', 'bad_request']) ||
    statusName === 'invalid_argument'
  );
}

function isAccountPolicyFailure(signal: string): boolean {
  return (
    matches(signal, ['your access was terminated', 'organization has been restricted']) ||
    (matches(signal, ['violation of our policies']) && matches(signal, ['access', 'terminated']))
  );
}

function modelPermissionFailure(signal: string): boolean {
  return matches(signal, [
    'does not have access to model',
    'model access',
    'not authorized to access model',
  ]);
}

function isModelNotFoundSignal(signal: string): boolean {
  return (
    matches(signal, MODEL_NOT_FOUND_CODES) ||
    MODEL_NOT_FOUND_MESSAGE_PATTERNS.some((pattern) => pattern.test(signal)) ||
    hasModelMissingRelation(signal)
  );
}

function hasModelMissingRelation(signal: string): boolean {
  for (const entity of signal.matchAll(MODEL_ENTITY_PATTERN)) {
    const start = (entity.index ?? 0) + entity[0].length;
    const tail = signal.slice(start, start + MODEL_MISSING_RELATION_MAX_CHARS);
    const conditionIndex = tail.search(MISSING_CONDITION_PATTERN);
    if (conditionIndex < 0) continue;
    const between = tail.slice(0, conditionIndex);
    if (!COMPETING_RESOURCE_PATTERN.test(between)) return true;
  }
  return false;
}

function retryableByCategory(category: GatewayErrorCategory): boolean {
  return (
    category === 'rate_limited' ||
    category === 'upstream_timeout' ||
    category === 'upstream_overloaded' ||
    category === 'upstream_server_error' ||
    category === 'network_error'
  );
}

function fallbackByCategory(category: GatewayErrorCategory): boolean {
  return (
    category === 'auth_invalid' ||
    category === 'permission_denied' ||
    category === 'quota_exhausted' ||
    category === 'billing_unavailable' ||
    category === 'rate_limited' ||
    category === 'model_unavailable' ||
    retryableByCategory(category)
  );
}

function targetAvailabilityByCategory(
  category: GatewayErrorCategory,
): GatewayTargetAvailability | null {
  if (category === 'auth_invalid' || category === 'permission_denied') return 'invalid';
  if (category === 'quota_exhausted' || category === 'billing_unavailable') return 'exhausted';
  if (category === 'rate_limited') return 'rate_limited';
  if (
    category === 'upstream_timeout' ||
    category === 'upstream_overloaded' ||
    category === 'upstream_server_error' ||
    category === 'network_error'
  ) {
    return 'quarantined';
  }
  return null;
}

function targetScopeByCategory(category: GatewayErrorCategory): GatewayErrorScope {
  if (
    category === 'auth_invalid' ||
    category === 'permission_denied' ||
    category === 'quota_exhausted' ||
    category === 'billing_unavailable' ||
    category === 'rate_limited'
  ) {
    return 'credential';
  }
  if (
    category === 'upstream_timeout' ||
    category === 'upstream_overloaded' ||
    category === 'upstream_server_error' ||
    category === 'network_error'
  ) {
    return 'target';
  }
  if (category === 'usage_limit_exceeded') return 'project';
  if (category === 'gateway_policy_blocked') return 'request';
  return category === 'unknown' ? 'none' : 'request';
}

function ttlByCategory(category: GatewayErrorCategory): number | null {
  if (category === 'auth_invalid' || category === 'permission_denied') return INVALID_TTL_MS;
  if (category === 'quota_exhausted' || category === 'billing_unavailable') {
    return EXHAUSTED_TTL_MS;
  }
  if (category === 'rate_limited') return RATE_LIMIT_TTL_MS;
  if (
    category === 'upstream_timeout' ||
    category === 'upstream_overloaded' ||
    category === 'upstream_server_error' ||
    category === 'network_error'
  ) {
    return QUARANTINE_TTL_MS;
  }
  return null;
}

function matches(input: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => input.includes(pattern));
}

function stringValue(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function normalizeProvider(provider: string): string {
  return provider.trim().toLowerCase() || 'unknown';
}
