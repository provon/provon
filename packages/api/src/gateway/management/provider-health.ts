import {
  assertAllowedGatewayProviderBaseUrl,
  type GatewayBaseUrlPolicy,
} from '@provon/gateway/providers/base-url-policy';
import { classifyProviderError } from '@provon/gateway/attempt/error-classification';

/**
 * A read-only probe of a decision server's `/health` endpoint.
 *
 * SystemOne-compatible decision servers expose `GET /health` with the loaded
 * model, modalities and batching capacity. The probe never sends a decision
 * request and is safe to run while configuring a connection.
 */
export interface ProbeDecisionServerHealthInput {
  /** Provider id used for base-URL shape and outbound-host policy. */
  providerId: string;
  /** Configured base origin, e.g. http://127.0.0.1:8018. */
  baseUrl: string;
  fetchImpl?: typeof fetch;
  baseUrlPolicy?: GatewayBaseUrlPolicy;
}

export interface DecisionServerHealthInfo {
  status?: string;
  model?: string;
  modalities?: readonly string[];
  maxLen?: number;
  tokenBudget?: number;
  maxBatch?: number;
  batchWaitMs?: number;
  queued?: number;
  serving?: unknown;
}

export interface DecisionServerHealthProbeResult {
  ok: boolean;
  status: number;
  url: string | null;
  durationMs: number;
  health: DecisionServerHealthInfo | null;
  error: string | null;
  errorCategory: string | null;
}

const HEALTH_TIMEOUT_MS = 5_000;
/** Health payloads are small status documents; cap buffering so a hostile or
 *  misconfigured endpoint cannot stream an unbounded body into memory. */
const HEALTH_MAX_BODY_BYTES = 1_024 * 1_024;

export async function probeDecisionServerHealth(
  input: ProbeDecisionServerHealthInput,
): Promise<DecisionServerHealthProbeResult> {
  const startedAt = Date.now();
  const baseUrl = input.baseUrl.trim().replace(/\/+$/, '');
  try {
    await assertAllowedGatewayProviderBaseUrl(input.providerId, baseUrl, input.baseUrlPolicy ?? {});
  } catch (error) {
    return {
      ok: false,
      status: 0,
      url: null,
      durationMs: Date.now() - startedAt,
      health: null,
      error: error instanceof Error ? error.message : 'Base URL is not allowed.',
      errorCategory: 'invalid_base_url',
    };
  }

  const url = `${baseUrl}/health`;
  let response: Response;
  try {
    response = await (input.fetchImpl ?? fetch)(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
  } catch (error) {
    return {
      ok: false,
      status: 0,
      url,
      durationMs: Date.now() - startedAt,
      health: null,
      error: error instanceof Error ? error.message : 'Health request failed.',
      errorCategory: 'network_error',
    };
  }

  let bodyText: string;
  let bodyTooLarge = false;
  try {
    const body = await readBoundedBody(response, HEALTH_MAX_BODY_BYTES);
    bodyText = body.text;
    bodyTooLarge = body.tooLarge;
  } catch (error) {
    // A reset or timeout while reading the body must not be reported as a
    // healthy empty response.
    return {
      ok: false,
      status: response.status,
      url,
      durationMs: Date.now() - startedAt,
      health: null,
      error: error instanceof Error ? error.message : 'Health response read failed.',
      errorCategory: 'network_error',
    };
  }
  const durationMs = Date.now() - startedAt;

  if (!response.ok) {
    const error = bodyText.slice(0, 500) || `Health endpoint returned ${response.status}.`;
    const classification = classifyProviderError({
      provider: input.providerId,
      status: response.status,
      bodyText: error,
      headers: response.headers,
    });
    return {
      ok: false,
      status: response.status,
      url,
      durationMs,
      health: null,
      error,
      errorCategory: classification?.category ?? null,
    };
  }

  if (bodyTooLarge) {
    return {
      ok: false,
      status: response.status,
      url,
      durationMs,
      health: null,
      error: `Health response exceeds ${HEALTH_MAX_BODY_BYTES} bytes.`,
      errorCategory: 'invalid_response',
    };
  }

  const health = parseHealth(bodyText);
  return {
    ok: true,
    status: response.status,
    url,
    durationMs,
    health,
    error: null,
    errorCategory: null,
  };
}

/**
 * Reads at most maxBytes from the response body. Returns tooLarge as soon as
 * the cap is exceeded and cancels the stream; a read/abort failure rejects so
 * the caller can classify it as a transport error instead of an empty health.
 */
async function readBoundedBody(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; tooLarge: boolean }> {
  const body = response.body;
  if (!body) {
    const text = await response.text();
    return { text, tooLarge: new TextEncoder().encode(text).byteLength > maxBytes };
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let receivedBytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      receivedBytes += value.byteLength;
      if (receivedBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { text: chunks.join('') + decoder.decode(), tooLarge: true };
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
  }
  chunks.push(decoder.decode());
  return { text: chunks.join(''), tooLarge: false };
}

function parseHealth(bodyText: string): DecisionServerHealthInfo | null {
  if (!bodyText.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const modalities = Array.isArray(record.modalities)
    ? record.modalities.filter((entry): entry is string => typeof entry === 'string')
    : undefined;
  return {
    ...(typeof record.status === 'string' ? { status: record.status } : {}),
    ...(typeof record.model === 'string' ? { model: record.model } : {}),
    ...(modalities ? { modalities } : {}),
    ...(typeof record.max_len === 'number' ? { maxLen: record.max_len } : {}),
    ...(typeof record.token_budget === 'number' ? { tokenBudget: record.token_budget } : {}),
    ...(typeof record.max_batch === 'number' ? { maxBatch: record.max_batch } : {}),
    ...(typeof record.batch_wait_ms === 'number' ? { batchWaitMs: record.batch_wait_ms } : {}),
    ...(typeof record.queued === 'number' ? { queued: record.queued } : {}),
    ...('serving' in record ? { serving: record.serving } : {}),
  };
}
