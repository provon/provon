import { fnv1a64BigInt } from 'fnv1a-64';
import { traceAttachmentBlobKey } from '@provon/observability/trace/blob-keys';
import type { JsonValue } from '@provon/telemetry-schema';
import type { BlobStore } from '@provon/observability/blob-store';

export interface TraceAttachmentSummary {
  mimeType: string;
  sizeBytes: number;
  label: string;
}

export interface TraceAttachmentReference {
  trace_attachment: {
    contentHash: string;
    blobKey: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    source:
      | 'data_uri'
      | 'blob_content'
      | 'inline_data'
      | 'source_data'
      | 'input_file'
      | 'request_body'
      | 'response_body'
      | 'large_text'
      | 'omitted';
    error?: string;
    truncated?: boolean;
  };
}

export interface TraceAttachmentExternalizerOptions {
  blobStore?: BlobStore;
  now?: () => number;
  limits?: TraceAttachmentExtractionLimits;
  maxConcurrentWrites?: number;
}

export interface TraceAttachmentExtractionLimits {
  largeTextThresholdBytes?: number;
  maxDataUriScanChars?: number;
  maxAttachmentBytes?: number;
  maxSpanAttachmentBytes?: number;
  maxPayloadAttachmentBytes?: number;
  maxAttachmentItems?: number;
}

export interface ExternalizeTraceAttachmentsOptions {
  projectId: string;
  blobStore?: BlobStore;
  traceId?: string | null;
  spanId?: string | null;
  createdAt: number;
  limits?: TraceAttachmentExtractionLimits;
  budget?: TraceAttachmentExtractionBudget;
  maxConcurrentWrites?: number;
}

export interface TraceAttachmentExtractionBudget {
  remainingSpanBytes: number;
  remainingPayloadBytes: number;
  remainingItems: number;
}

interface ResolvedTraceAttachmentLimits {
  largeTextThresholdBytes: number;
  maxDataUriScanChars: number;
  maxAttachmentBytes: number;
  maxSpanAttachmentBytes: number;
  maxPayloadAttachmentBytes: number;
  maxAttachmentItems: number;
}

type TraceAttachmentSource = TraceAttachmentReference['trace_attachment']['source'];

export function traceAttachmentContent(input: {
  content: string;
  mimeType?: string | null;
  source: Extract<TraceAttachmentSource, 'request_body' | 'response_body'>;
}): JsonValue {
  return {
    type: 'trace_attachment',
    source: input.source,
    mime_type: input.mimeType ?? 'text/plain',
    content: input.content,
  };
}

interface ParsedDataUri {
  start: number;
  end: number;
  mimeType: string;
  base64: string;
}

const DEFAULT_TRACE_ATTACHMENT_LIMITS: ResolvedTraceAttachmentLimits = {
  largeTextThresholdBytes: 64 * 1024,
  maxDataUriScanChars: 1024 * 1024,
  maxAttachmentBytes: 2 * 1024 * 1024,
  maxSpanAttachmentBytes: 8 * 1024 * 1024,
  maxPayloadAttachmentBytes: 32 * 1024 * 1024,
  maxAttachmentItems: 32,
};
const DATA_URI_PREFIX = 'data:';
const BASE64_DECODE_CHUNK_CHARS = 64 * 1024;
const DEFAULT_MAX_CONCURRENT_ATTACHMENT_WRITES = 4;
const textEncoder = new TextEncoder();

export function summarizeDataUriAttachment(value: string): TraceAttachmentSummary | null {
  const parsed = parseExactDataUri(value);
  if (!parsed) return null;

  const mimeType = parsed.mimeType;
  const sizeBytes = estimateBase64Bytes(parsed.base64);
  return {
    mimeType,
    sizeBytes,
    label: base64AttachmentLabel(mimeType, sizeBytes),
  };
}

export function summarizeBase64AttachmentContent(
  content: string,
  mimeType = 'application/octet-stream',
): TraceAttachmentSummary {
  const sizeBytes = estimateBase64Bytes(content);
  return {
    mimeType,
    sizeBytes,
    label: base64AttachmentLabel(mimeType, sizeBytes),
  };
}

export function sanitizeTraceAttachments(value: unknown): unknown {
  if (typeof value === 'string') return sanitizeBase64String(value);
  if (Array.isArray(value)) return value.map(sanitizeTraceAttachments);
  if (!value || typeof value !== 'object') return value;

  const obj = value as Record<string, unknown>;
  const mimeType = firstString(obj['mime_type'], obj['media_type']) ?? 'application/octet-stream';
  const forced = forcedAttachmentContent(obj);
  if (forced) {
    return {
      trace_attachment: {
        contentHash: hashOmittedTraceAttachment([forced.mimeType, forced.source, forced.content]),
        blobKey: '',
        mimeType: forced.mimeType,
        sizeBytes: utf8Size(forced.content),
        sha256: '',
        source: forced.source,
        truncated: true,
      },
    };
  }

  return Object.fromEntries(
    Object.entries(obj).map(([key, entry]) => {
      if (base64AttachmentSource(obj, key) && typeof entry === 'string') {
        const parsed = parseExactDataUri(entry);
        return [
          key,
          `[${parsed ? base64AttachmentLabel(parsed.mimeType, estimateBase64Bytes(parsed.base64)) : summarizeBase64AttachmentContent(entry, mimeType).label}]`,
        ];
      }
      return [key, sanitizeTraceAttachments(entry)];
    }),
  );
}

export async function externalizeTraceAttachments(
  value: unknown,
  opts: ExternalizeTraceAttachmentsOptions,
): Promise<unknown> {
  return externalizeTraceAttachmentsWithLimiter(
    value,
    opts,
    new AttachmentWriteLimiter(opts.maxConcurrentWrites),
  );
}

async function externalizeTraceAttachmentsWithLimiter(
  value: unknown,
  opts: ExternalizeTraceAttachmentsOptions,
  writeLimiter: AttachmentWriteLimiter,
): Promise<unknown> {
  if (!opts.blobStore) return sanitizeTraceAttachments(value);
  const limits = resolveLimits(opts.limits);
  const budget =
    opts.budget ??
    ({
      remainingSpanBytes: limits.maxSpanAttachmentBytes,
      remainingPayloadBytes: limits.maxPayloadAttachmentBytes,
      remainingItems: limits.maxAttachmentItems,
    } satisfies TraceAttachmentExtractionBudget);
  const childOpts: InternalExternalizeTraceAttachmentsOptions = {
    ...opts,
    limits,
    budget,
    writeLimiter,
  };

  if (typeof value === 'string') return externalizeTraceAttachmentString(value, childOpts);
  if (Array.isArray(value)) {
    return Promise.all(value.map((entry) => externalizeTraceAttachmentsValue(entry, childOpts)));
  }
  if (!value || typeof value !== 'object') return value;

  const obj = value as Record<string, unknown>;
  const mimeType = firstString(obj['mime_type'], obj['media_type']) ?? 'application/octet-stream';
  const forced = forcedAttachmentContent(obj);
  if (forced) {
    return putTextAttachment(forced.content, forced.mimeType, forced.source, childOpts);
  }

  const entries = await Promise.all(
    Object.entries(obj).map(async ([key, entry]) => {
      const source = base64AttachmentSource(obj, key);
      if (source && typeof entry === 'string') {
        const parsed = parseExactDataUri(entry);
        return [
          key,
          parsed
            ? await putBase64Attachment(parsed.base64, parsed.mimeType, source, childOpts)
            : await putBase64Attachment(entry, mimeType, source, childOpts),
        ] as const;
      }
      return [key, await externalizeTraceAttachmentsValue(entry, childOpts)] as const;
    }),
  );

  return Object.fromEntries(entries);
}

function externalizeTraceAttachmentsValue(
  value: unknown,
  opts: InternalExternalizeTraceAttachmentsOptions,
): Promise<unknown> {
  return externalizeTraceAttachmentsWithLimiter(value, opts, opts.writeLimiter);
}

type InternalExternalizeTraceAttachmentsOptions = ExternalizeTraceAttachmentsOptions & {
  limits: ResolvedTraceAttachmentLimits;
  budget: TraceAttachmentExtractionBudget;
  writeLimiter: AttachmentWriteLimiter;
};

async function externalizeTraceAttachmentString(
  value: string,
  opts: InternalExternalizeTraceAttachmentsOptions,
): Promise<string | TraceAttachmentReference> {
  const limits = resolveLimits(opts.limits);
  const budget = ensureBudget(opts, limits);
  const firstDataUriIndex = value.indexOf(DATA_URI_PREFIX);

  if (firstDataUriIndex === -1) return externalizeLargeTextIfNeeded(value, opts, limits, budget);

  if (value.length > limits.maxDataUriScanChars && firstDataUriIndex !== 0) {
    return externalizeLargeTextIfNeeded(value, opts, limits, budget);
  }

  const exact = parseExactDataUri(value);
  if (exact) return putBase64Attachment(exact.base64, exact.mimeType, 'data_uri', opts);

  let result = '';
  let lastIndex = 0;
  let cursor = firstDataUriIndex;
  while (cursor >= 0 && cursor < value.length && cursor < limits.maxDataUriScanChars) {
    const parsed = parseDataUriAt(value, cursor);
    if (!parsed) {
      cursor = value.indexOf(DATA_URI_PREFIX, cursor + DATA_URI_PREFIX.length);
      continue;
    }

    result += value.slice(lastIndex, parsed.start);
    const reference = await putBase64Attachment(parsed.base64, parsed.mimeType, 'data_uri', opts);
    result += traceAttachmentInlineLabel(reference);
    lastIndex = parsed.end;
    cursor = value.indexOf(DATA_URI_PREFIX, parsed.end);
  }

  if (lastIndex === 0) return externalizeLargeTextIfNeeded(value, opts, limits, budget);
  return result + value.slice(lastIndex);
}

export function sanitizeBase64String(value: string): string {
  if (value.indexOf(DATA_URI_PREFIX) === -1) {
    return utf8Size(value) > DEFAULT_TRACE_ATTACHMENT_LIMITS.largeTextThresholdBytes
      ? `[large text omitted (text/plain, ${formatBytes(utf8Size(value))})]`
      : value;
  }

  const exact = parseExactDataUri(value);
  if (exact) return `[${base64AttachmentLabel(exact.mimeType, estimateBase64Bytes(exact.base64))}]`;

  let result = '';
  let lastIndex = 0;
  let cursor = value.indexOf(DATA_URI_PREFIX);
  while (
    cursor >= 0 &&
    cursor < value.length &&
    cursor < DEFAULT_TRACE_ATTACHMENT_LIMITS.maxDataUriScanChars
  ) {
    const parsed = parseDataUriAt(value, cursor);
    if (!parsed) {
      cursor = value.indexOf(DATA_URI_PREFIX, cursor + DATA_URI_PREFIX.length);
      continue;
    }
    result += value.slice(lastIndex, parsed.start);
    result += `[${base64AttachmentLabel(parsed.mimeType, estimateBase64Bytes(parsed.base64))}]`;
    lastIndex = parsed.end;
    cursor = value.indexOf(DATA_URI_PREFIX, parsed.end);
  }
  return lastIndex === 0 ? value : result + value.slice(lastIndex);
}

export class TraceAttachmentExternalizer {
  private readonly blobStore?: BlobStore;
  private readonly now: () => number;
  private readonly limits?: TraceAttachmentExtractionLimits;
  private readonly writeLimiter: AttachmentWriteLimiter;

  constructor(opts: TraceAttachmentExternalizerOptions) {
    if (opts.blobStore) this.blobStore = opts.blobStore;
    this.now = opts.now ?? (() => Date.now());
    if (opts.limits) this.limits = opts.limits;
    this.writeLimiter = new AttachmentWriteLimiter(opts.maxConcurrentWrites);
  }

  async externalizeSpan(
    projectId: string,
    span: { trace_id: string; span_id: string } & Record<string, unknown>,
  ): Promise<unknown> {
    return externalizeTraceAttachmentsWithLimiter(
      span,
      {
        projectId,
        ...(this.blobStore ? { blobStore: this.blobStore } : {}),
        ...(this.limits ? { limits: this.limits } : {}),
        traceId: span.trace_id,
        spanId: span.span_id,
        createdAt: spanRetentionTimeMs(span, this.now()),
      },
      this.writeLimiter,
    );
  }
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!Number.isFinite(bytes) || !bytes || bytes <= 0) return 'unknown size';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function base64AttachmentLabel(mimeType: string, sizeBytes: number): string {
  return `base64 attachment omitted (${mimeType}, ${formatBytes(sizeBytes)})`;
}

function estimateBase64Bytes(value: string): number {
  let chars = 0;
  let padding = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] ?? '';
    if (isAsciiWhitespace(char)) continue;
    chars += 1;
    padding = char === '=' ? Math.min(2, padding + 1) : 0;
  }
  return Math.max(0, Math.floor((chars * 3) / 4) - padding);
}

async function putBase64Attachment(
  content: string,
  mimeType: string,
  source: TraceAttachmentSource,
  opts: InternalExternalizeTraceAttachmentsOptions,
): Promise<TraceAttachmentReference> {
  const limits = resolveLimits(opts.limits);
  const budget = ensureBudget(opts, limits);
  const sizeBytes = estimateBase64Bytes(content);
  const limitError = consumeBudget(sizeBytes, limits, budget);
  if (limitError) return omittedTraceAttachment(mimeType, sizeBytes, limitError);

  return opts.writeLimiter.run(async () => {
    const body = decodeBase64Body(content, limits.maxAttachmentBytes);
    const sha256 = await sha256Base64Url(body);
    const contentHash = await attachmentContentHash(mimeType, sha256);
    const blobKey = traceAttachmentBlobKey({
      projectId: opts.projectId,
      timeMs: opts.createdAt,
      contentHash,
    });
    const result = opts.blobStore!.putStream
      ? await opts.blobStore!.putStream({
          key: blobKey,
          body: readableStreamFromBytes(body),
        })
      : await opts.blobStore!.put({ key: blobKey, body });

    return {
      trace_attachment: {
        contentHash,
        blobKey,
        mimeType,
        sizeBytes: result.sizeBytes,
        sha256,
        source,
      },
    };
  });
}

async function externalizeLargeTextIfNeeded(
  value: string,
  opts: InternalExternalizeTraceAttachmentsOptions,
  limits: ResolvedTraceAttachmentLimits,
  budget: TraceAttachmentExtractionBudget,
): Promise<string | TraceAttachmentReference> {
  const sizeBytes = utf8Size(value);
  if (sizeBytes <= limits.largeTextThresholdBytes) return value;

  return putTextAttachment(value, 'text/plain', 'large_text', opts, limits, budget);
}

async function putTextAttachment(
  value: string,
  mimeType: string,
  source: TraceAttachmentSource,
  opts: InternalExternalizeTraceAttachmentsOptions,
  resolvedLimits?: ResolvedTraceAttachmentLimits,
  resolvedBudget?: TraceAttachmentExtractionBudget,
): Promise<TraceAttachmentReference> {
  const limits = resolvedLimits ?? resolveLimits(opts.limits);
  const budget = resolvedBudget ?? ensureBudget(opts, limits);
  const sizeBytes = utf8Size(value);
  const limitError = consumeBudget(sizeBytes, limits, budget);
  if (limitError) return omittedTraceAttachment(mimeType, sizeBytes, limitError);

  return opts.writeLimiter.run(async () => {
    const body = textEncoder.encode(value);
    const sha256 = await sha256Base64Url(body);
    const contentHash = await attachmentContentHash(mimeType, sha256);
    const blobKey = traceAttachmentBlobKey({
      projectId: opts.projectId,
      timeMs: opts.createdAt,
      contentHash,
    });
    const result = await opts.blobStore!.put({ key: blobKey, body });

    return {
      trace_attachment: {
        contentHash,
        blobKey,
        mimeType,
        sizeBytes: result.sizeBytes,
        sha256,
        source,
      },
    };
  });
}

function decodeBase64Body(value: string, maxBytes: number): Uint8Array {
  const expectedBytes = estimateBase64Bytes(value);
  if (expectedBytes > maxBytes) throw new Error('base64 attachment exceeds maximum size');
  const output = new Uint8Array(expectedBytes);
  let carry = '';
  let written = 0;

  for (let offset = 0; offset < value.length; offset += BASE64_DECODE_CHUNK_CHARS) {
    const normalized = value
      .slice(offset, offset + BASE64_DECODE_CHUNK_CHARS)
      .replace(/[ \n\r\t]/g, '');
    if (!isBase64Text(normalized)) {
      throw new Error('invalid base64 attachment content');
    }
    const combined = carry + normalized;
    const isLast = offset + BASE64_DECODE_CHUNK_CHARS >= value.length;
    const decodeChars = isLast ? combined.length : Math.floor(combined.length / 4) * 4;
    const encoded = combined.slice(0, decodeChars);
    if (!isLast && encoded.includes('=')) throw new Error('invalid base64 attachment content');
    if (encoded.length > 0) {
      const chunk = decodeBase64Segment(encoded);
      output.set(chunk, written);
      written += chunk.byteLength;
    }
    carry = combined.slice(decodeChars);
  }

  if (carry.length > 0) {
    const chunk = decodeBase64Segment(carry);
    output.set(chunk, written);
    written += chunk.byteLength;
  }
  if (written !== expectedBytes) throw new Error('invalid base64 attachment content');
  return output;
}

function readableStreamFromBytes(body: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(body);
      controller.close();
    },
  });
}

function decodeBase64Segment(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

class AttachmentWriteLimiter {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly limit: number;

  constructor(limit = DEFAULT_MAX_CONCURRENT_ATTACHMENT_WRITES) {
    this.limit = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1;
  }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    this.active += 1;
    try {
      return await operation();
    } finally {
      this.active -= 1;
      this.waiting.shift()?.();
    }
  }
}

async function sha256Base64Url(body: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', arrayBufferForDigest(body));
  const bytes = new Uint8Array(digest);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function attachmentContentHash(mimeType: string, sha256: string): Promise<string> {
  return sha256Base64Url(textEncoder.encode(`${mimeType}\0${sha256}`));
}

function arrayBufferForDigest(body: Uint8Array): ArrayBuffer {
  if (
    body.buffer instanceof ArrayBuffer &&
    body.byteOffset === 0 &&
    body.byteLength === body.buffer.byteLength
  ) {
    return body.buffer;
  }
  const copy = new Uint8Array(body.byteLength);
  copy.set(body);
  return copy.buffer;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

function forcedAttachmentContent(
  obj: Record<string, unknown>,
): { content: string; mimeType: string; source: TraceAttachmentSource } | null {
  if (stringLower(obj['type']) !== 'trace_attachment') return null;
  const content = firstString(obj['content'], obj['data']);
  if (!content) return null;
  const source = traceAttachmentSource(obj['source']) ?? 'large_text';
  return {
    content,
    mimeType: firstString(obj['mime_type'], obj['media_type']) ?? 'text/plain',
    source,
  };
}

function base64AttachmentSource(
  obj: Record<string, unknown>,
  key: string,
): TraceAttachmentSource | null {
  const type = stringLower(obj['type']);
  if ((key === 'content' || key === 'data') && type === 'blob') return 'blob_content';
  if (key === 'data' && type === 'base64') return 'source_data';
  if (
    key === 'data' &&
    (typeof obj['mime_type'] === 'string' || typeof obj['media_type'] === 'string')
  ) {
    return 'inline_data';
  }
  if (key === 'file_data' && type === 'input_file') return 'input_file';
  return null;
}

function traceAttachmentSource(value: unknown): TraceAttachmentSource | null {
  if (typeof value !== 'string') return null;
  if (
    value === 'data_uri' ||
    value === 'blob_content' ||
    value === 'inline_data' ||
    value === 'source_data' ||
    value === 'input_file' ||
    value === 'request_body' ||
    value === 'response_body' ||
    value === 'large_text' ||
    value === 'omitted'
  ) {
    return value;
  }
  return null;
}

function stringLower(value: unknown): string | null {
  return typeof value === 'string' ? value.toLowerCase() : null;
}

function spanRetentionTimeMs(
  span: { start_ms?: unknown; startTimeUnixNano?: unknown } & Record<string, unknown>,
  fallback: number,
): number {
  if (typeof span.start_ms === 'number' && Number.isFinite(span.start_ms)) return span.start_ms;
  if (typeof span.startTimeUnixNano === 'number' && Number.isFinite(span.startTimeUnixNano)) {
    return Math.floor(span.startTimeUnixNano / 1_000_000);
  }
  if (typeof span.startTimeUnixNano === 'string' && /^\d+$/.test(span.startTimeUnixNano)) {
    return Math.floor(Number(span.startTimeUnixNano) / 1_000_000);
  }
  return fallback;
}

function resolveLimits(
  limits: TraceAttachmentExtractionLimits | ResolvedTraceAttachmentLimits | undefined,
): ResolvedTraceAttachmentLimits {
  return {
    largeTextThresholdBytes:
      limits?.largeTextThresholdBytes ?? DEFAULT_TRACE_ATTACHMENT_LIMITS.largeTextThresholdBytes,
    maxDataUriScanChars:
      limits?.maxDataUriScanChars ?? DEFAULT_TRACE_ATTACHMENT_LIMITS.maxDataUriScanChars,
    maxAttachmentBytes:
      limits?.maxAttachmentBytes ?? DEFAULT_TRACE_ATTACHMENT_LIMITS.maxAttachmentBytes,
    maxSpanAttachmentBytes:
      limits?.maxSpanAttachmentBytes ?? DEFAULT_TRACE_ATTACHMENT_LIMITS.maxSpanAttachmentBytes,
    maxPayloadAttachmentBytes:
      limits?.maxPayloadAttachmentBytes ??
      DEFAULT_TRACE_ATTACHMENT_LIMITS.maxPayloadAttachmentBytes,
    maxAttachmentItems:
      limits?.maxAttachmentItems ?? DEFAULT_TRACE_ATTACHMENT_LIMITS.maxAttachmentItems,
  };
}

function ensureBudget(
  opts: ExternalizeTraceAttachmentsOptions,
  limits: ResolvedTraceAttachmentLimits,
): TraceAttachmentExtractionBudget {
  if (opts.budget) return opts.budget;
  const budget = {
    remainingSpanBytes: limits.maxSpanAttachmentBytes,
    remainingPayloadBytes: limits.maxPayloadAttachmentBytes,
    remainingItems: limits.maxAttachmentItems,
  };
  opts.budget = budget;
  return budget;
}

function consumeBudget(
  sizeBytes: number,
  limits: ResolvedTraceAttachmentLimits,
  budget: TraceAttachmentExtractionBudget,
): string | null {
  if (sizeBytes > limits.maxAttachmentBytes) {
    return `attachment exceeds maximum size (${formatBytes(sizeBytes)} > ${formatBytes(limits.maxAttachmentBytes)})`;
  }
  if (budget.remainingItems <= 0) return 'trace attachment item limit exceeded';
  if (sizeBytes > budget.remainingSpanBytes) return 'trace attachment byte budget exceeded';
  if (sizeBytes > budget.remainingPayloadBytes)
    return 'trace attachment payload byte budget exceeded';
  budget.remainingItems -= 1;
  budget.remainingSpanBytes -= sizeBytes;
  budget.remainingPayloadBytes -= sizeBytes;
  return null;
}

async function omittedTraceAttachment(
  mimeType: string,
  sizeBytes: number,
  error: string,
): Promise<TraceAttachmentReference> {
  const sha256 = await sha256Base64Url(textEncoder.encode(`${mimeType}:${sizeBytes}:${error}`));
  const contentHash = hashOmittedTraceAttachment([mimeType, String(sizeBytes), error]);
  return {
    trace_attachment: {
      contentHash,
      blobKey: '',
      mimeType,
      sizeBytes,
      sha256,
      source: 'omitted',
      error,
      truncated: true,
    },
  };
}

function parseExactDataUri(value: string): ParsedDataUri | null {
  const parsed = parseDataUriAt(value, 0);
  return parsed && parsed.end === value.length ? parsed : null;
}

function parseDataUriAt(value: string, start: number): ParsedDataUri | null {
  if (!value.startsWith(DATA_URI_PREFIX, start)) return null;
  let cursor = start + DATA_URI_PREFIX.length;
  const mimeStart = cursor;
  while (cursor < value.length && isMimeChar(value[cursor] ?? '')) cursor += 1;
  const mimeType = value.slice(mimeStart, cursor);
  if (!isSupportedMimeType(mimeType)) return null;
  if (value.slice(cursor, cursor + 8).toLowerCase() !== ';base64,') return null;
  cursor += 8;

  const base64Start = cursor;
  while (cursor < value.length) {
    const ch = value[cursor] ?? '';
    if (!isBase64Char(ch) && !isAsciiWhitespace(ch)) break;
    cursor += 1;
  }
  if (cursor === base64Start) return null;

  return {
    start,
    end: cursor,
    mimeType,
    base64: value.slice(base64Start, cursor),
  };
}

function isSupportedMimeType(value: string): boolean {
  const slash = value.indexOf('/');
  return slash > 0 && slash < value.length - 1;
}

function isMimeChar(value: string): boolean {
  return /^[a-zA-Z0-9.+/-]$/.test(value);
}

function isBase64Char(value: string): boolean {
  return (
    (value >= 'A' && value <= 'Z') ||
    (value >= 'a' && value <= 'z') ||
    (value >= '0' && value <= '9') ||
    value === '+' ||
    value === '/' ||
    value === '='
  );
}

function isBase64Text(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if (!isBase64Char(value[index] ?? '')) return false;
  }
  return true;
}

function isAsciiWhitespace(value: string): boolean {
  return value === ' ' || value === '\n' || value === '\r' || value === '\t';
}

function utf8Size(value: string): number {
  return textEncoder.encode(value).byteLength;
}

function traceAttachmentInlineLabel(reference: TraceAttachmentReference): string {
  const attachment = reference.trace_attachment;
  if (attachment.truncated || attachment.error) {
    return `[${attachment.contentHash}: attachment omitted (${attachment.mimeType}, ${formatBytes(attachment.sizeBytes)}, ${attachment.error ?? 'truncated'})]`;
  }
  return `[${attachment.contentHash}: ${base64AttachmentLabel(attachment.mimeType, attachment.sizeBytes)}]`;
}

/**
 * Omitted-attachment content identity hash: fixed prefix `obom` plus a
 * fixed-width 13-character base36 FNV-1a 64 digest from `fnv1a-64`. The part
 * list is JSON-encoded before hashing so part boundaries stay unforgeable and
 * the same input always reproduces the hash. It is scoped to the attachment
 * omission branch and exports no generic generator.
 */
export function hashOmittedTraceAttachment(parts: readonly string[]): string {
  const digest = fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
  return `obom${digest}`;
}
