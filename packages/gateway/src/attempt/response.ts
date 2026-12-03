import type { GatewayErrorClassification } from './error-classification.js';
import { headersForKnownBody } from '../http/headers.js';
import { parseJsonRecord as parseJsonObject, recordValue as parseRecord } from '../http/json.js';
import type { GatewayAttempt } from './types.js';

export interface AttemptFailureSummary {
  index: number;
  source: string;
  provider: string;
  upstreamProvider: string;
  model: string | null;
  status: number;
  errorType: string;
  errorCategory?: string;
  errorSource?: string;
  errorScope?: string;
  targetId?: string;
  credentialId?: string;
  providerCode?: string;
  providerType?: string;
  errorMessage?: string;
}

export function attemptFailureSummary(input: {
  attempt: GatewayAttempt;
  status: number;
  errorType: string | null;
  errorClassification?: GatewayErrorClassification | null;
  errorMessage?: string;
}): AttemptFailureSummary {
  const classification = input.errorClassification;
  return {
    index: input.attempt.index,
    source: input.attempt.source,
    provider: input.attempt.provider,
    upstreamProvider: input.attempt.upstream.provider,
    model: input.attempt.upstreamModel,
    status: input.status,
    errorType: input.errorType ?? `${input.attempt.provider}.http_${input.status}`,
    ...(classification ? { errorCategory: classification.category } : {}),
    ...(classification ? { errorSource: classification.source } : {}),
    ...(classification ? { errorScope: classification.targetScope } : {}),
    ...(input.attempt.upstream.target?.id ? { targetId: input.attempt.upstream.target.id } : {}),
    ...(input.attempt.upstream.credential?.id
      ? { credentialId: input.attempt.upstream.credential.id }
      : {}),
    ...(classification?.providerCode ? { providerCode: classification.providerCode } : {}),
    ...(classification?.providerType ? { providerType: classification.providerType } : {}),
    ...(input.errorMessage ? { errorMessage: input.errorMessage } : {}),
  };
}

export async function gatewayFailureResponse(
  response: Response,
  attempts: AttemptFailureSummary[],
): Promise<Response> {
  const text = await response.text().catch(() => '');
  const body = gatewayFailureBody(text, response.status, attempts);
  const headers = headersForKnownBody(response.headers);
  headers.set('content-type', 'application/json');
  return new Response(JSON.stringify(body), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<{ bodyText: string; truncated: boolean }> {
  if (!response.body) return { bodyText: '', truncated: false };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  const limit = Math.max(0, maxBytes);
  let sizeBytes = 0;
  let truncated = false;

  const cancelRead = () => {
    void reader.cancel(signal?.reason).catch(() => undefined);
  };
  signal?.addEventListener('abort', cancelRead, { once: true });
  try {
    if (signal?.aborted) cancelRead();
    while (true) {
      const { done, value } = await reader.read();
      if (signal?.aborted) throw signal.reason;
      if (done) break;
      if (sizeBytes + value.byteLength > limit) {
        const remaining = Math.max(0, limit - sizeBytes);
        if (remaining > 0) {
          chunks.push(decoder.decode(value.slice(0, remaining), { stream: true }));
          sizeBytes += remaining;
        }
        truncated = true;
        void reader.cancel().catch(() => undefined);
        break;
      }
      sizeBytes += value.byteLength;
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return { bodyText: chunks.join(''), truncated };
  } finally {
    signal?.removeEventListener('abort', cancelRead);
    reader.releaseLock();
  }
}

export function providerErrorMessage(bodyText: string): string | undefined {
  const parsed = parseJsonObject(bodyText);
  const error = parseRecord(parsed?.error);
  return (
    stringValue(error?.message) ??
    stringValue(error?.type) ??
    stringValue(error?.code) ??
    (bodyText ? bodyText.slice(0, 500) : undefined)
  );
}

export function providerFetchFailedResponse(message: string): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: 'UPSTREAM_REQUEST_FAILED',
        message,
        details: {},
      },
    }),
    { status: 502, headers: { 'content-type': 'application/json' } },
  );
}

export function circuitOpenResponse(): Response {
  return jsonFailureResponse(
    503,
    'UPSTREAM_CIRCUIT_OPEN',
    'circuit breaker open for upstream target',
  );
}

export function jsonFailureResponse(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message, details: {} } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function gatewayFailureBody(
  bodyText: string,
  status: number,
  attempts: AttemptFailureSummary[],
): Record<string, unknown> {
  const parsed = parseJsonObject(bodyText);
  const fallbackError = {
    code: `UPSTREAM_HTTP_${status}`,
    message: bodyText || `upstream request failed with status ${status}`,
    details: {},
  };
  if (!parsed) return { error: { ...fallbackError, attempts } };

  const error = parseRecord(parsed.error);
  if (error) {
    return {
      ...parsed,
      error: {
        ...error,
        attempts,
      },
    };
  }

  if (typeof parsed.error === 'string') {
    return {
      ...parsed,
      error: {
        code: parsed.error,
        message: parsed.error,
        attempts,
      },
    };
  }

  return {
    ...parsed,
    error: {
      ...fallbackError,
      attempts,
    },
  };
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
