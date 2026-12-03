import { describe, expect, it } from 'vitest';
import type { OtlpGeneratedProtobufMessage } from './generated/trace-root.js';
import traceRoot from './generated/trace-root.js';
import {
  createOtlpProtobufDecoders,
  otlpTraceProtobufDecoder,
  requireOtlpProtobufDecoder,
} from './protobuf.js';

interface DecodedSpan {
  name: string;
  kind: number;
  traceId: string;
  spanId: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
}
interface DecodedTraceRequest {
  resourceSpans: Array<{ scopeSpans: Array<{ spans: DecodedSpan[] }> }>;
}

const proto = (
  traceRoot as unknown as {
    opentelemetry: {
      proto: {
        trace: { v1: Record<string, OtlpGeneratedProtobufMessage> };
        collector: { trace: { v1: Record<string, OtlpGeneratedProtobufMessage> } };
      };
    };
  }
).opentelemetry.proto;

function encodeTraceRequest(): Uint8Array {
  const { ResourceSpans, ScopeSpans, Span } = proto.trace.v1;
  const { ExportTraceServiceRequest } = proto.collector.trace.v1;
  const request = ExportTraceServiceRequest.create!({
    resourceSpans: [
      ResourceSpans.create!({
        scopeSpans: [
          ScopeSpans.create!({
            spans: [
              Span.create!({
                traceId: new Uint8Array(16).fill(1),
                spanId: new Uint8Array(8).fill(2),
                name: 'GET /',
                kind: 2,
                startTimeUnixNano: '1700000000000000000',
                endTimeUnixNano: '1700000000000000009',
              }),
            ],
          }),
        ],
      }),
    ],
  });
  return ExportTraceServiceRequest.encode!(request).finish();
}

describe('OTLP traces protobuf decoder', () => {
  it('decodes a trace request with longs as strings, enums as numbers, bytes as base64', () => {
    const decoded = otlpTraceProtobufDecoder(encodeTraceRequest()) as DecodedTraceRequest;
    const span = decoded.resourceSpans[0].scopeSpans[0].spans[0];
    expect(span.name).toBe('GET /');
    expect(span.kind).toBe(2);
    expect(span.startTimeUnixNano).toBe('1700000000000000000');
    expect(span.endTimeUnixNano).toBe('1700000000000000009');
    expect(typeof span.traceId).toBe('string');
    expect(span.traceId).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(span.spanId).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });

  it('ships only a traces decoder from the factory', () => {
    const decoders = createOtlpProtobufDecoders();
    expect(decoders.traces).toBe(otlpTraceProtobufDecoder);
    expect(decoders.logs).toBeUndefined();
    expect(decoders.metrics).toBeUndefined();
  });

  it('requires a configured decoder for logs and metrics', () => {
    const decoders = createOtlpProtobufDecoders();
    expect(() => requireOtlpProtobufDecoder(decoders, 'logs')).toThrow(
      /OTLP logs protobuf decoder is not configured/,
    );
    expect(() => requireOtlpProtobufDecoder(decoders, 'metrics')).toThrow(
      /OTLP metrics protobuf decoder is not configured/,
    );
    expect(requireOtlpProtobufDecoder(decoders, 'traces')).toBe(otlpTraceProtobufDecoder);
  });
});
