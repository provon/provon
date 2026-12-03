import type { IngestSignal } from '../ingest/queue.js';
import traceRoot from './generated/trace-root.js';

export type OtlpProtobufDeserializer = (body: Uint8Array) => unknown | Promise<unknown>;

/**
 * Runtime OTLP protobuf decoders, keyed by signal.
 *
 * Only the traces signal ships a decoder: the bundled protobuf root is
 * traces-only (see `./generated/trace-root.js`). The `logs`/`metrics` slots
 * remain part of the shape because the OTLP routes and ingest pipeline are
 * signal-generic; those signals are stopped at the enabled-signal gate before a
 * decoder is ever requested.
 */
export interface OtlpProtobufDecoders {
  traces?: OtlpProtobufDeserializer;
  logs?: OtlpProtobufDeserializer;
  metrics?: OtlpProtobufDeserializer;
}

const OTLP_PROTOBUF_OBJECT_OPTIONS = {
  longs: String,
  enums: Number,
  bytes: String,
  arrays: true,
  objects: true,
} as const;

const traceRequestType = traceRoot.opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest;

export const otlpTraceProtobufDecoder: OtlpProtobufDeserializer = (body) =>
  traceRequestType.toObject(traceRequestType.decode(body), OTLP_PROTOBUF_OBJECT_OPTIONS);

/**
 * Builds the protobuf decoders available in every Provon runtime: traces only.
 */
export function createOtlpProtobufDecoders(): OtlpProtobufDecoders {
  return { traces: otlpTraceProtobufDecoder };
}

export function requireOtlpProtobufDecoder(
  decoders: OtlpProtobufDecoders | undefined,
  signal: IngestSignal,
): OtlpProtobufDeserializer {
  const decoder = decoders?.[signal];
  if (decoder) return decoder;
  throw new Error(`OTLP ${signal} protobuf decoder is not configured for this runtime.`);
}
