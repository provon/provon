/**
 * Curated TypeScript type definitions for the generated traces-only protobuf
 * static root (`src/otlp/generated/trace-root.js`).
 *
 * This is a codegen *input*, versioned alongside the vendored `.proto`
 * definitions in this directory. `scripts/generate-trace-root.mjs` copies it
 * verbatim (with a generated banner prepended) into `src/otlp/generated/`, so
 * the in-src declaration is a build artifact and must never be hand-edited.
 * Change the type definitions here, then rerun:
 *
 *   pnpm --filter @provon/observability generate
 *
 * The runtime module is a protobufjs static module that also exposes the
 * common/resource/trace message namespaces, but only the collector trace
 * request type is part of Provon's contract, so it is typed explicitly while
 * the remaining namespaces are left loosely typed.
 */
export interface OtlpGeneratedProtobufMessage {
  create?(properties?: Record<string, unknown>): unknown;
  encode?(message: unknown): { finish(): Uint8Array };
  decode(input: Uint8Array, length?: number): unknown;
  toObject(message: unknown, options?: Record<string, unknown>): unknown;
}

interface ProtobufNamespace {
  [name: string]: OtlpGeneratedProtobufMessage | ProtobufNamespace;
}

declare const traceRoot: {
  opentelemetry: {
    proto: {
      collector: {
        trace: {
          v1: {
            ExportTraceServiceRequest: OtlpGeneratedProtobufMessage;
            ExportTraceServiceResponse: OtlpGeneratedProtobufMessage;
            ExportTracePartialSuccess: OtlpGeneratedProtobufMessage;
          } & ProtobufNamespace;
        };
      } & ProtobufNamespace;
    } & ProtobufNamespace;
  };
};

export default traceRoot;
