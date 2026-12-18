// OTLP upload utilities used by both capture paths (sync backfill + hooks live).
//
// Two upload modes coexist:
//   - postOtlpTraces: direct fetch to an OTLP/HTTP endpoint (hooks runtime,
//     must stay dependency-light for cold start)
//   - uploadOtlpExport: through CliApiClient (sync, returns job ids, retries)
//
// Both share the chunking logic so a large transcript is split into
// payloads that respect the server's size limit.

import type { OtlpJsonSpan, OtlpTraceExportRequest } from '@provon/observability/otlp/encode';
import type { CliApiClient } from '../api-client.js';
import { CliApiError } from '../cli-errors.js';

const DEFAULT_MAX_PAYLOAD_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_BASE_MS = 500;

export interface OtlpUploadOptions {
  maxPayloadBytes?: number;
  maxRetries?: number;
  retryBaseMs?: number;
}

export interface OtlpUploadResult {
  payloads: number;
  bytes: number;
  jobIds: string[];
}

// ---------- Chunking (pure logic for both sync and hooks) ----------

export function chunkOtlpExport(
  payload: OtlpTraceExportRequest,
  maxPayloadBytes: number,
): OtlpTraceExportRequest[] {
  const maxBytes = Math.max(1, Math.floor(maxPayloadBytes));
  const resource = payload.resourceSpans[0];
  const scope = resource?.scopeSpans[0];
  const spans = scope?.spans ?? [];
  if (!resource || !scope || spans.length === 0) return [payload];
  if (payloadSizeBytes(payload) <= maxBytes) return [payload];

  const rootSpan = spans[0]!;
  const chunks: OtlpTraceExportRequest[] = [];
  let current: OtlpJsonSpan[] = [rootSpan];

  for (const span of spans.slice(1)) {
    const candidate = cloneWithSpans(payload, [...current, span]);
    if (payloadSizeBytes(candidate) <= maxBytes) {
      current.push(span);
      continue;
    }
    if (current.length === 1) {
      const single = cloneWithSpans(payload, [rootSpan, span]);
      if (payloadSizeBytes(single) > maxBytes) {
        throw new Error(`OTLP span exceeds max payload size (${maxBytes} bytes).`);
      }
      chunks.push(single);
      current = [rootSpan];
      continue;
    }
    chunks.push(cloneWithSpans(payload, current));
    current = [rootSpan, span];
  }

  if (current.length > 0) chunks.push(cloneWithSpans(payload, current));
  return chunks;
}

function cloneWithSpans(
  payload: OtlpTraceExportRequest,
  spans: OtlpJsonSpan[],
): OtlpTraceExportRequest {
  const resource = payload.resourceSpans[0]!;
  const scope = resource.scopeSpans[0]!;
  return {
    resourceSpans: [
      {
        resource: resource.resource,
        scopeSpans: [
          {
            scope: scope.scope,
            spans,
          },
        ],
      },
    ],
  };
}

function payloadSizeBytes(payload: OtlpTraceExportRequest): number {
  return Buffer.byteLength(JSON.stringify(payload), 'utf8');
}

// ---------- Direct fetch upload (hooks runtime) ----------

export interface DirectOtlpUploadInput {
  endpoint: string;
  headers?: Record<string, string>;
  payload: OtlpTraceExportRequest;
  maxPayloadBytes?: number;
  timeoutMs?: number;
}

/**
 * POST an OTLP trace export directly to an OTLP/HTTP endpoint via fetch.
 * Used by the hooks runtime where a full CliApiClient would be too heavy.
 * Chunks large payloads automatically. Returns true only when every chunk was
 * accepted (2xx); false on any transport/HTTP failure so callers can keep
 * their watermark un-advanced and replay the same stable spans. Never throws
 * into the agent hook.
 */
export async function postOtlpTraces(input: DirectOtlpUploadInput): Promise<boolean> {
  const url = input.endpoint.endsWith('/traces')
    ? input.endpoint
    : `${input.endpoint.replace(/\/+$/, '')}/traces`;
  const chunks = chunkOtlpExport(input.payload, input.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES);
  const signal =
    input.timeoutMs && input.timeoutMs > 0 ? AbortSignal.timeout(input.timeoutMs) : undefined;
  for (const chunk of chunks) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(input.headers ?? {}) },
        body: JSON.stringify(chunk),
        ...(signal ? { signal } : {}),
      });
      if (!res.ok) {
        // Best-effort: hooks must not surface errors to the agent. The caller
        // treats this as "not acknowledged" and replays on the next event.
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

// ---------- CliApiClient upload (sync backfill) ----------

export async function uploadOtlpExport(
  client: CliApiClient,
  payload: OtlpTraceExportRequest,
  options: OtlpUploadOptions = {},
): Promise<OtlpUploadResult> {
  const chunks = chunkOtlpExport(payload, options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES);
  const jobIds: string[] = [];
  let bytes = 0;
  for (const chunk of chunks) {
    bytes += payloadSizeBytes(chunk);
    const response = await uploadWithRetry(client, chunk, options);
    if (typeof response.jobId === 'string') jobIds.push(response.jobId);
  }
  return { payloads: chunks.length, bytes, jobIds };
}

async function uploadWithRetry(
  client: CliApiClient,
  payload: OtlpTraceExportRequest,
  options: OtlpUploadOptions,
): Promise<{ jobId?: string }> {
  const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? DEFAULT_MAX_RETRIES));
  const retryBaseMs = Math.max(0, Math.floor(options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS));
  let attempt = 0;
  while (true) {
    try {
      return await client.uploadOtlpTraces<{ jobId?: string }>(
        payload as unknown as Record<string, unknown>,
      );
    } catch (error) {
      if (!(error instanceof CliApiError) || !error.retryable || attempt >= maxRetries) {
        throw error;
      }
      await delay(retryBaseMs * 2 ** attempt);
      attempt += 1;
    }
  }
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}
