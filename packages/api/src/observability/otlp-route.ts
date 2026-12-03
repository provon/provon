/**
 * OTLP/HTTP ingest routes.
 *
 * OTLP request bodies are decoded/decompressed as a stream into a
 * {@link BlobStore}, and a small descriptor is enqueued in an
 * {@link IngestQueue}. A background {@link IngestWorker} decodes/enriches/writes
 * the records. The OTLP producer sees a 200 only after the staged blob and queue
 * job are durably written.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import {
  isResponse,
  requireApiKeyCapability,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { isApiKeyAccessRestricted, type RequestContext } from '@provon/auth/request-context';
import type { BlobPutResult, BlobStore } from '@provon/observability/blob-store';
import { blobDatePath, encodePathPart } from '@provon/observability/blob-keys';

/**
 * Staging key for uploaded OTLP payloads awaiting decode. Lives here rather
 * than in core because this route is the only writer.
 */
function otlpStagingBlobKey(input: {
  projectId: string;
  signal: 'traces' | 'logs' | 'metrics';
  timeMs: number;
  jobId: string;
  extension: string;
}): string {
  return `otlp-staging/projects/${encodePathPart(input.projectId)}/${blobDatePath(
    input.timeMs,
  )}/${encodePathPart(input.signal)}/${encodePathPart(input.jobId)}.${encodePathPart(
    input.extension,
  )}`;
}
import type {
  IngestJob,
  IngestPayloadFormat,
  IngestQueue,
  IngestSignal,
} from '@provon/observability/ingest/queue';
import {
  ENABLED_OTLP_SIGNALS,
  isIngestBackpressureError,
  type IngestBackpressureStatus,
} from '@provon/observability/ingest/queue';
import type { OtlpProtobufDecoders } from '@provon/observability/otlp/protobuf';
import { createIngestJobId } from '@provon/observability/ingest/identity';

export interface OtlpRouteOptions {
  authResolver?: AuthResolver;
  /** Decoded OTLP payload size ceiling. Default 10 MB per contracts.md §4. */
  maxBodyBytes?: number;
  /** Staging area for decoded OTLP payloads. */
  blobStore: BlobStore;
  /** Durable job dispatch for OTLP ingest. */
  ingestQueue: IngestQueue;
  /**
   * Signals accepted by this runtime. Defaults to the product-enabled set
   * (traces only); deployments may pass an explicit, binding-gated list.
   */
  enabledSignals?: readonly IngestSignal[];
  /** Runtime-owned protobuf decoders. Protobuf ingest is rejected when absent. */
  otlpProtobufDecoders?: OtlpProtobufDecoders;
  /** Optional id factory. */
  generateJobId?: () => string;
  /** Optional clock for tests. */
  now?: () => number;
}

interface AsyncIngestDependencies {
  blobStore: BlobStore;
  ingestQueue: IngestQueue;
  generateJobId: () => string;
  now: () => number;
  enabledSignals: ReadonlySet<IngestSignal>;
  otlpProtobufDecoders?: OtlpProtobufDecoders;
}

export function createOtlpRoute(opts: OtlpRouteOptions): Hono {
  const maxDecodedPayloadBytes = opts.maxBodyBytes ?? 10 * 1024 * 1024;
  const authResolver = opts.authResolver ?? defaultAuthResolver();
  const route = new Hono();
  const asyncDeps: AsyncIngestDependencies = {
    blobStore: opts.blobStore,
    ingestQueue: opts.ingestQueue,
    generateJobId: opts.generateJobId ?? defaultJobIdFactory(),
    now: opts.now ?? (() => Date.now()),
    enabledSignals: new Set(opts.enabledSignals ?? ENABLED_OTLP_SIGNALS),
    ...(opts.otlpProtobufDecoders ? { otlpProtobufDecoders: opts.otlpProtobufDecoders } : {}),
  };

  route.post('/v1/traces', (c) =>
    stageAndEnqueueOtlpRequest(c, authResolver, 'traces', maxDecodedPayloadBytes, asyncDeps),
  );
  route.post('/v1/logs', (c) =>
    stageAndEnqueueOtlpRequest(c, authResolver, 'logs', maxDecodedPayloadBytes, asyncDeps),
  );
  route.post('/v1/metrics', (c) =>
    stageAndEnqueueOtlpRequest(c, authResolver, 'metrics', maxDecodedPayloadBytes, asyncDeps),
  );

  return route;
}

async function stageAndEnqueueOtlpRequest(
  c: Context,
  authResolver: AuthResolver,
  signal: IngestSignal,
  maxDecodedPayloadBytes: number,
  deps: AsyncIngestDependencies,
): Promise<Response> {
  if (!deps.enabledSignals.has(signal)) return signalNotEnabled(c, signal);
  const requestContext = await resolveOtlpRequestContext(authResolver, c);
  if (isResponse(requestContext)) return requestContext;
  const capabilityError = requireApiKeyCapability(requestContext, 'telemetry:ingest');
  if (capabilityError) return capabilityError;
  if (isApiKeyAccessRestricted(requestContext.actor)) return ingestionSuspended(c);
  const stagedPayload = await stageDecodedOtlpPayload(
    c,
    requestContext.projectId,
    signal,
    maxDecodedPayloadBytes,
    deps,
  );
  if (isResponse(stagedPayload)) return stagedPayload;
  let job: IngestJob;
  try {
    job = await enqueueStagedIngestJob(requestContext, signal, stagedPayload, deps);
  } catch (err) {
    if (isIngestBackpressureError(err)) {
      return ingestBackpressureResponse(c, err.status);
    }
    throw err;
  }
  return c.json({ partialSuccess: {}, queued: true, jobId: job.id });
}

function ingestBackpressureResponse(c: Context, status: IngestBackpressureStatus): Response {
  if (status.retryAfterMs !== undefined) {
    c.header('Retry-After', String(Math.max(1, Math.ceil(status.retryAfterMs / 1000))));
  }
  return c.json(
    {
      error: {
        code: 'INGEST_QUEUE_BACKPRESSURE',
        message: status.reason ?? 'OTLP ingest queue is temporarily backpressured',
        details: {
          ...(status.pendingJobs !== undefined ? { pendingJobs: status.pendingJobs } : {}),
          ...(status.maxPendingJobs !== undefined ? { maxPendingJobs: status.maxPendingJobs } : {}),
        },
      },
    },
    503,
  );
}

interface OtlpPayloadMetadata {
  contentType: string;
  transportEncoding: 'identity' | 'gzip' | 'deflate';
  payloadFormat: IngestPayloadFormat;
  extension: 'json' | 'pb';
}

interface StagedOtlpPayload extends OtlpPayloadMetadata {
  jobId: string;
  blobKey: string;
  payloadContentHash: string;
  sizeBytes: number;
  createdAtMs: number;
}

async function enqueueStagedIngestJob(
  requestContext: Pick<RequestContext, 'organizationId' | 'projectId'>,
  signal: IngestSignal,
  stagedPayload: StagedOtlpPayload,
  deps: AsyncIngestDependencies,
): Promise<IngestJob> {
  const job: IngestJob = {
    id: stagedPayload.jobId,
    organizationId: requestContext.organizationId,
    projectId: requestContext.projectId,
    signal,
    payloadFormat: stagedPayload.payloadFormat,
    contentType: stagedPayload.contentType,
    contentEncoding: 'identity',
    blobKey: stagedPayload.blobKey,
    payloadContentHash: stagedPayload.payloadContentHash,
    idempotencyKey: `${requestContext.projectId}:${signal}:${stagedPayload.payloadContentHash}`,
    sizeBytes: stagedPayload.sizeBytes,
    createdAtMs: stagedPayload.createdAtMs,
  };
  try {
    await deps.ingestQueue.enqueue(job);
  } catch (err) {
    await deps.blobStore.delete?.(stagedPayload.blobKey).catch(() => {});
    throw err;
  }
  return job;
}

function defaultJobIdFactory(): () => string {
  let counter = 0;
  return () => {
    counter = (counter + 1) >>> 0;
    return `${createIngestJobId()}${counter.toString(36)}`;
  };
}

async function stageDecodedOtlpPayload(
  c: Context,
  projectId: string,
  signal: IngestSignal,
  maxDecodedPayloadBytes: number,
  deps: AsyncIngestDependencies,
): Promise<StagedOtlpPayload | Response> {
  const metadataResult = resolveOtlpPayloadMetadata(c, signal, deps.otlpProtobufDecoders);
  if (isResponse(metadataResult)) return metadataResult;
  const metadata = metadataResult;
  const sizeCheck = rejectOversizedContentLength(c, maxDecodedPayloadBytes);
  if (sizeCheck) return sizeCheck;

  const jobId = deps.generateJobId();
  const createdAtMs = deps.now();
  const key = otlpStagingBlobKey({
    projectId,
    signal,
    timeMs: createdAtMs,
    jobId,
    extension: metadata.extension,
  });

  let result: BlobPutResult;
  try {
    result = await putDecodedPayloadBlob({
      blobStore: deps.blobStore,
      key,
      transportEncoding: metadata.transportEncoding,
      decodedPayloadSizeBytes: decodedPayloadSizeBytes(c, metadata.transportEncoding),
      maxDecodedPayloadBytes,
      requestBody: c.req.raw.body,
    });
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return c.json(errorBody('PAYLOAD_TOO_LARGE', 'decompressed body exceeds maximum size'), 413);
    }
    return c.json(
      errorBody('OTLP_STAGING_UNAVAILABLE', 'OTLP payload staging is temporarily unavailable'),
      503,
    );
  }

  return {
    ...metadata,
    jobId,
    blobKey: result.key,
    payloadContentHash: result.contentHash,
    sizeBytes: result.sizeBytes,
    createdAtMs,
  };
}

function resolveOtlpPayloadMetadata(
  c: Context,
  signal: IngestSignal,
  protobufDecoders: OtlpProtobufDecoders | undefined,
): OtlpPayloadMetadata | Response {
  const contentType = c.req.header('content-type') ?? '';
  const contentEncodingResult = parseContentEncoding(c, c.req.header('content-encoding'));
  if (isResponse(contentEncodingResult)) return contentEncodingResult;
  const transportEncoding = contentEncodingResult;

  if (contentType.includes('application/x-protobuf')) {
    if (!protobufDecoders?.[signal]) {
      return c.json(
        errorBody(
          'VALIDATION_FAILED',
          `OTLP ${signal} protobuf ingest is not configured for this runtime`,
        ),
        422,
      );
    }
    return {
      contentType,
      transportEncoding,
      payloadFormat: 'otlp_http_protobuf_v1',
      extension: 'pb',
    };
  }

  if (contentType.includes('application/json')) {
    return {
      contentType,
      transportEncoding,
      payloadFormat: 'otlp_http_json_v1',
      extension: 'json',
    };
  }

  return c.json(
    errorBody(
      'VALIDATION_FAILED',
      `unsupported content-type "${contentType}"; expected application/json or application/x-protobuf`,
    ),
    422,
  );
}

interface PutDecodedPayloadBlobInput {
  blobStore: BlobStore;
  key: string;
  transportEncoding: 'identity' | 'gzip' | 'deflate';
  decodedPayloadSizeBytes?: number;
  maxDecodedPayloadBytes: number;
  requestBody: ReadableStream<Uint8Array> | null;
}

async function putDecodedPayloadBlob(input: PutDecodedPayloadBlobInput): Promise<BlobPutResult> {
  if (!input.blobStore.putStream) {
    const decodedBytes = await readDecodedStreamBytes(
      input.requestBody,
      input.maxDecodedPayloadBytes,
      input.transportEncoding,
    );
    return input.blobStore.put({
      key: input.key,
      body: decodedBytes,
    });
  }

  const decodedPayload = decodedPayloadStream(input.requestBody, input.transportEncoding);
  return input.blobStore.putStream({
    key: input.key,
    body: limitReadableStream(decodedPayload, input.maxDecodedPayloadBytes),
    ...(input.decodedPayloadSizeBytes !== undefined
      ? { sizeBytes: input.decodedPayloadSizeBytes }
      : {}),
  });
}

function rejectOversizedContentLength(c: Context, maxDecodedPayloadBytes: number): Response | null {
  const contentLengthHeader = c.req.header('content-length');
  if (!contentLengthHeader) return null;
  const declared = Number(contentLengthHeader);
  if (!Number.isFinite(declared) || declared <= maxDecodedPayloadBytes) return null;
  return c.json(errorBody('PAYLOAD_TOO_LARGE', 'body exceeds maximum size'), 413);
}

function decodedPayloadSizeBytes(
  c: Context,
  transportEncoding: 'identity' | 'gzip' | 'deflate',
): number | undefined {
  if (transportEncoding !== 'identity') return undefined;
  const contentLengthHeader = c.req.header('content-length');
  if (!contentLengthHeader) return undefined;
  const parsed = Number(contentLengthHeader);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

async function readDecodedStreamBytes(
  body: ReadableStream<Uint8Array> | null,
  maxDecodedPayloadBytes: number,
  transportEncoding: 'identity' | 'gzip' | 'deflate',
): Promise<Uint8Array> {
  return readBytesWithLimit(decodedPayloadStream(body, transportEncoding), maxDecodedPayloadBytes);
}

function decodedPayloadStream(
  body: ReadableStream<Uint8Array> | null,
  transportEncoding: 'identity' | 'gzip' | 'deflate',
): ReadableStream<Uint8Array> {
  const stream = body ?? emptyReadableStream();
  if (transportEncoding === 'identity') return stream;
  const ctor = (
    globalThis as unknown as {
      DecompressionStream?: new (
        format: 'gzip' | 'deflate',
      ) => TransformStream<Uint8Array, Uint8Array>;
    }
  ).DecompressionStream;
  if (!ctor) {
    throw new Error('DecompressionStream is not available in this runtime');
  }
  return stream.pipeThrough(new ctor(transportEncoding));
}

function limitReadableStream(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): ReadableStream<Uint8Array> {
  let total = 0;
  return stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength;
        if (total > maxBytes) {
          throw new PayloadTooLargeError('payload too large');
        }
        controller.enqueue(chunk);
      },
    }),
  );
}

function emptyReadableStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close();
    },
  });
}

function parseContentEncoding(
  c: Context,
  value: string | undefined,
): 'identity' | 'gzip' | 'deflate' | Response {
  if (!value || /^identity$/i.test(value)) return 'identity';
  const normalized = value.trim().toLowerCase();
  if (normalized === 'gzip' || normalized === 'deflate') return normalized;
  return c.json(
    errorBody(
      'VALIDATION_FAILED',
      `unsupported content-encoding "${value}"; expected identity, gzip, or deflate`,
    ),
    422,
  );
}

class PayloadTooLargeError extends Error {}

async function readBytesWithLimit(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new PayloadTooLargeError('payload too large');
    }
    chunks.push(value);
  }
  return concatBytes(chunks, total);
}

function concatBytes(chunks: Uint8Array[], total: number): Uint8Array {
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function resolveOtlpRequestContext(
  authResolver: AuthResolver,
  c: Context,
): Promise<RequestContext | Response> {
  return resolveRequestContext(authResolver, c.req.raw);
}

function errorBody(code: string, message: string) {
  return { error: { code, message, details: {} } };
}

function ingestionSuspended(c: Context): Response {
  return c.json(
    errorBody('INGESTION_SUSPENDED', 'OTLP ingestion is suspended for this project'),
    402,
  );
}

function signalNotEnabled(c: Context, signal: IngestSignal): Response {
  return c.json(
    errorBody('OTLP_SIGNAL_NOT_ENABLED', `OTLP ${signal} ingest is not enabled for this runtime`),
    501,
  );
}
