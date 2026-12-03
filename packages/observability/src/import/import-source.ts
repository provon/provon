import type { OTelSpan, OTelSpanInput } from '@provon/telemetry-schema';
import { decodeOtlpJson } from '../otlp/decode.js';
import { requireOtlpProtobufDecoder, type OtlpProtobufDecoders } from '../otlp/protobuf.js';
import { normalizeTelemetrySpan } from '../telemetry-normalizer.js';

/**
 * Trace import adapters normalize an external source into `OTelSpan[]` at the
 * import boundary. Downstream ingest can then treat spans as already-shaped and
 * avoid repeating full schema validation on the hot write path.
 */

export type ImportFormat = 'otlp-json' | 'otlp-protobuf' | 'provon-spans';

export interface ImportResult {
  format: ImportFormat;
  spans: OTelSpan[];
  rejected: Array<{ index: number; reason: string }>;
}

export interface FileImportInput {
  /** Declared format. When omitted the registry sniffs by content. */
  format?: ImportFormat;
  filename?: string;
  contentType?: string | null;
  bytes: Uint8Array;
}

export interface ImportAdapter {
  format: ImportFormat;
  /** Cheap content check used when the caller does not declare a format. */
  matches(input: FileImportInput): boolean;
  decode(
    input: FileImportInput,
    options: ImportFromFileOptions,
  ): Promise<ImportResult> | ImportResult;
}

export interface ImportFromFileOptions {
  protobufDecoders?: Pick<OtlpProtobufDecoders, 'traces'>;
}

const decoder = new TextDecoder();

function textOf(input: FileImportInput): string {
  return decoder.decode(input.bytes);
}

function isProtobufContentType(contentType: string | null | undefined): boolean {
  return typeof contentType === 'string' && contentType.includes('protobuf');
}

const otlpJsonAdapter: ImportAdapter = {
  format: 'otlp-json',
  matches(input) {
    if (isProtobufContentType(input.contentType)) return false;
    const text = textOf(input).trimStart();
    if (!text.startsWith('{')) return false;
    return text.includes('resourceSpans') || text.includes('"scopeSpans"');
  },
  decode(input) {
    const raw = JSON.parse(textOf(input)) as unknown;
    const decoded = decodeOtlpJson(raw);
    return { format: 'otlp-json', spans: decoded.spans, rejected: decoded.rejected };
  },
};

const otlpProtobufAdapter: ImportAdapter = {
  format: 'otlp-protobuf',
  matches(input) {
    if (isProtobufContentType(input.contentType)) return true;
    return /\.otlp(\.pb|\.protobuf)?$/i.test(input.filename ?? '') && !looksLikeJson(input);
  },
  async decode(input, options) {
    const decoded = decodeOtlpJson(
      await requireOtlpProtobufDecoder(options.protobufDecoders, 'traces')(input.bytes),
    );
    return { format: 'otlp-protobuf', spans: decoded.spans, rejected: decoded.rejected };
  },
};

/**
 * Already-projected Provon spans (e.g. a `GET /traces/:id` export saved to a
 * file). The body is either a bare `OTelSpan[]` or `{ spans: OTelSpan[] }`.
 */
const provonSpansAdapter: ImportAdapter = {
  format: 'provon-spans',
  matches(input) {
    const decoded = decodeProvonSpanText(textOf(input), false);
    return decoded.recognized;
  },
  decode(input) {
    const decoded = decodeProvonSpanText(textOf(input), true);
    return {
      format: 'provon-spans',
      spans: decoded.spans,
      rejected: decoded.rejected,
    };
  },
};

const fileAdapters: readonly ImportAdapter[] = [
  otlpJsonAdapter,
  otlpProtobufAdapter,
  provonSpansAdapter,
];

/** Decode an uploaded file into spans, sniffing the format when not declared. */
export async function importFromFile(
  input: FileImportInput,
  options: ImportFromFileOptions = {},
): Promise<ImportResult> {
  const adapter = resolveFileAdapter(input);
  if (!adapter) {
    return {
      format: input.format ?? 'otlp-json',
      spans: [],
      rejected: [{ index: -1, reason: 'unrecognized import format' }],
    };
  }
  return adapter.decode(input, options);
}

function resolveFileAdapter(input: FileImportInput): ImportAdapter | null {
  if (input.format) {
    return fileAdapters.find((adapter) => adapter.format === input.format) ?? null;
  }
  return fileAdapters.find((adapter) => safeMatches(adapter, input)) ?? null;
}

function safeMatches(adapter: ImportAdapter, input: FileImportInput): boolean {
  try {
    return adapter.matches(input);
  } catch {
    return false;
  }
}

function looksLikeJson(input: FileImportInput): boolean {
  const head = decoder.decode(input.bytes.subarray(0, 64)).trimStart();
  return head.startsWith('{') || head.startsWith('[');
}

function decodeProvonSpanText(
  text: string,
  includeRejected: boolean,
): {
  recognized: boolean;
  spans: OTelSpan[];
  rejected: Array<{ index: number; reason: string }>;
} {
  const entries = provonSpanEntries(text);
  const recognized = entries.some((entry) => isSpanLike(entry.value));
  if (!recognized) return { recognized: false, spans: [], rejected: [] };

  const spans: OTelSpan[] = [];
  const rejected: Array<{ index: number; reason: string }> = [];
  for (const entry of entries) {
    if (!isSpanLike(entry.value)) {
      if (includeRejected) rejected.push({ index: entry.index, reason: 'not a Provon span' });
      continue;
    }
    try {
      spans.push(normalizeTelemetrySpan(entry.value as OTelSpanInput));
    } catch (error) {
      if (includeRejected) {
        rejected.push({
          index: entry.index,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  return { recognized, spans, rejected };
}

function provonSpanEntries(text: string): Array<{ index: number; value: unknown }> {
  const trimmed = text.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { spans?: unknown }).spans)
        ? (parsed as { spans: unknown[] }).spans
        : [parsed];
    return list.map((value, index) => ({ index, value }));
  } catch {
    const entries: Array<{ index: number; value: unknown }> = [];
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      try {
        entries.push({ index, value: JSON.parse(line) as unknown });
      } catch {
        entries.push({ index, value: null });
      }
    }
    return entries;
  }
}

function isSpanLike(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { span_id?: unknown }).span_id === 'string' &&
    typeof (value as { trace_id?: unknown }).trace_id === 'string'
  );
}
