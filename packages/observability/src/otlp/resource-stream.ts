import type { IngestSignal } from '../ingest/queue.js';

export interface OtlpResourceFrame<T> {
  readonly value: T;
  readonly sizeBytes: number;
}

export class OtlpStreamSizeLimitError extends Error {
  constructor(
    readonly sizeBytes: number,
    readonly maxBytes: number,
  ) {
    super(`OTLP payload exceeds maximum size (${sizeBytes} > ${maxBytes} bytes)`);
    this.name = 'OtlpStreamSizeLimitError';
  }
}

const JSON_RESOURCE_KEYS: Record<IngestSignal, string> = {
  traces: 'resourceSpans',
  logs: 'resourceLogs',
  metrics: 'resourceMetrics',
};
const MAX_JSON_ROOT_KEY_CHARS = 256;

export async function* streamOtlpJsonResourceEnvelopes(
  body: ReadableStream<Uint8Array>,
  signal: IngestSignal,
  maxBytes: number,
): AsyncGenerator<OtlpResourceFrame<Record<string, unknown>>> {
  const resourceKey = JSON_RESOURCE_KEYS[signal];
  const scanner = new JsonResourceArrayScanner(resourceKey);
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let sizeBytes = 0;
  let completed = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      sizeBytes += value.byteLength;
      enforceSizeLimit(sizeBytes, maxBytes);
      const text = decoder.decode(value, { stream: true });
      for (const resourceJson of scanner.push(text)) {
        yield jsonResourceEnvelope(resourceKey, resourceJson);
      }
    }
    const tail = decoder.decode();
    for (const resourceJson of scanner.push(tail)) {
      yield jsonResourceEnvelope(resourceKey, resourceJson);
    }
    scanner.finish();
    completed = true;
  } finally {
    if (!completed) await reader.cancel('OTLP JSON resource stream stopped').catch(() => undefined);
    reader.releaseLock();
  }
}

export async function* streamOtlpProtobufResourceFrames(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
): AsyncGenerator<OtlpResourceFrame<Uint8Array>> {
  const parser = new ProtobufResourceFrameParser();
  const reader = body.getReader();
  let sizeBytes = 0;
  let completed = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      sizeBytes += value.byteLength;
      enforceSizeLimit(sizeBytes, maxBytes);
      for (const payload of parser.push(value)) {
        yield {
          value: wrapProtobufResource(payload),
          sizeBytes: payload.byteLength,
        };
      }
    }
    parser.finish();
    completed = true;
  } finally {
    if (!completed) {
      await reader.cancel('OTLP protobuf resource stream stopped').catch(() => undefined);
    }
    reader.releaseLock();
  }
}

function jsonResourceEnvelope(
  resourceKey: string,
  resourceJson: string,
): OtlpResourceFrame<Record<string, unknown>> {
  let resource: unknown;
  try {
    resource = JSON.parse(resourceJson);
  } catch (error) {
    throw new Error(`invalid OTLP JSON resource: ${errorMessage(error)}`);
  }
  if (!resource || typeof resource !== 'object' || Array.isArray(resource)) {
    throw new Error(`invalid OTLP JSON resource in ${resourceKey}: expected object`);
  }
  return {
    value: { [resourceKey]: [resource] },
    // Native UTF-8 byte measurement: a JS-level per-byte pass over every
    // resource would double the pure-JS work of the whole payload.
    sizeBytes: new Blob([resourceJson]).size,
  };
}

function enforceSizeLimit(sizeBytes: number, maxBytes: number): void {
  const safeMax = Math.max(1, Math.floor(maxBytes));
  if (sizeBytes > safeMax) throw new OtlpStreamSizeLimitError(sizeBytes, safeMax);
}

type RootPhase = 'before-root' | 'key-or-end' | 'colon' | 'value' | 'after-value' | 'done';

class JsonResourceArrayScanner {
  private phase: RootPhase = 'before-root';
  private currentKey = '';
  private readingKey = false;
  private keyEscaped = false;
  private keyRaw = '';
  private skippingValue = false;
  private skipDepth = 0;
  private skipString = false;
  private skipEscaped = false;
  private targetStarted = false;
  private targetEnded = false;
  private targetExpectValue = true;
  private resourceJsonParts: string[] = [];
  private resourceChunkStart: number | null = null;
  private resourceDepth = 0;
  private resourceString = false;
  private resourceEscaped = false;

  constructor(private readonly resourceKey: string) {}

  *push(text: string): Generator<string> {
    let index = 0;
    while (index < text.length) {
      if (this.resourceDepth > 0) {
        this.resourceChunkStart ??= index;
        const closed = this.scanResourceChars(text, index);
        index = closed.nextIndex;
        if (closed.closed) {
          this.resourceJsonParts.push(text.slice(this.resourceChunkStart, index));
          const completed = this.resourceJsonParts.join('');
          this.resourceJsonParts = [];
          this.resourceChunkStart = null;
          this.targetExpectValue = false;
          yield completed;
        }
        continue;
      }
      const char = text[index]!;
      index += 1;
      if (this.skippingValue) {
        this.updateSkippedValue(char);
        continue;
      }
      if (this.readingKey) {
        this.updateKey(char);
        continue;
      }

      if (this.targetStarted && !this.targetEnded) {
        if (isJsonWhitespace(char)) continue;
        if (this.targetExpectValue) {
          if (char === ']') {
            this.targetEnded = true;
            this.phase = 'after-value';
            continue;
          }
          if (char !== '{') {
            throw new Error(`invalid OTLP JSON ${this.resourceKey}: expected resource object`);
          }
          this.resourceJsonParts = [];
          this.resourceChunkStart = index - 1;
          this.resourceDepth = 1;
          this.resourceString = false;
          this.resourceEscaped = false;
          continue;
        }
        if (char === ',') {
          this.targetExpectValue = true;
          continue;
        }
        if (char === ']') {
          this.targetEnded = true;
          this.phase = 'after-value';
          continue;
        }
        throw new Error(`invalid OTLP JSON ${this.resourceKey}: expected comma or array end`);
      }

      switch (this.phase) {
        case 'before-root':
          if (isJsonWhitespace(char)) continue;
          if (char !== '{') throw new Error('invalid OTLP JSON: expected top-level object');
          this.phase = 'key-or-end';
          break;
        case 'key-or-end':
          if (isJsonWhitespace(char) || char === ',') continue;
          if (char === '}') {
            this.phase = 'done';
            continue;
          }
          if (char !== '"') throw new Error('invalid OTLP JSON: expected top-level property');
          this.readingKey = true;
          this.keyRaw = '';
          this.keyEscaped = false;
          break;
        case 'colon':
          if (isJsonWhitespace(char)) continue;
          if (char !== ':') throw new Error('invalid OTLP JSON: expected colon');
          this.phase = 'value';
          break;
        case 'value':
          if (isJsonWhitespace(char)) continue;
          if (this.currentKey === this.resourceKey) {
            if (char !== '[') {
              throw new Error(`invalid OTLP JSON ${this.resourceKey}: expected array`);
            }
            this.targetStarted = true;
            this.targetExpectValue = true;
            continue;
          }
          this.startSkippedValue(char);
          break;
        case 'after-value':
          if (isJsonWhitespace(char)) continue;
          if (char === ',') {
            this.phase = 'key-or-end';
            continue;
          }
          if (char === '}') {
            this.phase = 'done';
            continue;
          }
          throw new Error('invalid OTLP JSON: expected comma or top-level object end');
        case 'done':
          if (!isJsonWhitespace(char)) {
            throw new Error('invalid OTLP JSON: trailing content');
          }
          break;
      }
    }
    if (this.resourceDepth > 0 && this.resourceChunkStart !== null) {
      this.resourceJsonParts.push(text.slice(this.resourceChunkStart));
      this.resourceChunkStart = null;
    }
  }

  finish(): void {
    if (
      this.phase !== 'done' ||
      this.readingKey ||
      this.skippingValue ||
      this.resourceDepth > 0 ||
      (this.targetStarted && !this.targetEnded)
    ) {
      throw new Error('invalid OTLP JSON: incomplete payload');
    }
  }

  private updateKey(char: string): void {
    if (this.keyEscaped) {
      this.appendKeyChar(char);
      this.keyEscaped = false;
      return;
    }
    if (char === '\\') {
      this.appendKeyChar(char);
      this.keyEscaped = true;
      return;
    }
    if (char === '"') {
      this.readingKey = false;
      try {
        this.currentKey = JSON.parse(`"${this.keyRaw}"`) as string;
      } catch (error) {
        throw new Error(`invalid OTLP JSON property: ${errorMessage(error)}`);
      }
      this.phase = 'colon';
      return;
    }
    this.appendKeyChar(char);
  }

  private appendKeyChar(char: string): void {
    if (this.keyRaw.length >= MAX_JSON_ROOT_KEY_CHARS) {
      throw new Error(
        `invalid OTLP JSON: top-level property exceeds ${MAX_JSON_ROOT_KEY_CHARS} characters`,
      );
    }
    this.keyRaw += char;
  }

  private startSkippedValue(char: string): void {
    this.skippingValue = true;
    this.skipString = char === '"';
    this.skipEscaped = false;
    this.skipDepth = char === '{' || char === '[' ? 1 : 0;
    if (this.skipDepth === 0 && !this.skipString && (char === ',' || char === '}')) {
      throw new Error('invalid OTLP JSON: missing top-level value');
    }
  }

  private updateSkippedValue(char: string): void {
    if (this.skipString) {
      if (this.skipEscaped) {
        this.skipEscaped = false;
      } else if (char === '\\') {
        this.skipEscaped = true;
      } else if (char === '"') {
        this.skipString = false;
        if (this.skipDepth === 0) {
          this.skippingValue = false;
          this.phase = 'after-value';
        }
      }
      return;
    }
    if (char === '"') {
      this.skipString = true;
      return;
    }
    if (char === '{' || char === '[') {
      this.skipDepth += 1;
      return;
    }
    if (char === '}' || char === ']') {
      if (this.skipDepth > 0) {
        this.skipDepth -= 1;
        if (this.skipDepth === 0) {
          this.skippingValue = false;
          this.phase = 'after-value';
        }
        return;
      }
    }
    if (this.skipDepth === 0 && (char === ',' || char === '}')) {
      this.skippingValue = false;
      this.phase = char === ',' ? 'key-or-end' : 'done';
    }
  }

  /**
   * Bulk-consumes resource characters starting at `start`.
   *
   * Resources account for nearly the whole payload, so ordinary characters are
   * skipped with native regex searches instead of a per-character JS state
   * update. Only JSON string boundaries, escapes and structural brackets need
   * inspection. Returns the next unconsumed index and whether the resource
   * closed on this chunk.
   */
  private scanResourceChars(text: string, start: number): { nextIndex: number; closed: boolean } {
    let index = start;
    while (index < text.length) {
      if (this.resourceString) {
        if (this.resourceEscaped) {
          this.resourceEscaped = false;
          index += 1;
          continue;
        }
        RESOURCE_STRING_BOUNDARY.lastIndex = index;
        const match = RESOURCE_STRING_BOUNDARY.exec(text);
        if (!match) return { nextIndex: text.length, closed: false };
        index = match.index + 1;
        if (match[0] === '"') {
          this.resourceString = false;
        } else {
          this.resourceEscaped = true;
        }
        continue;
      }
      RESOURCE_STRUCTURAL_CHAR.lastIndex = index;
      const match = RESOURCE_STRUCTURAL_CHAR.exec(text);
      if (!match) return { nextIndex: text.length, closed: false };
      index = match.index + 1;
      const char = match[0];
      if (char === '"') {
        this.resourceString = true;
      } else if (char === '{' || char === '[') {
        this.resourceDepth += 1;
      } else {
        this.resourceDepth -= 1;
        if (this.resourceDepth === 0) {
          return { nextIndex: index, closed: true };
        }
      }
    }
    return { nextIndex: index, closed: false };
  }
}

const RESOURCE_STRING_BOUNDARY = /["\\]/g;
const RESOURCE_STRUCTURAL_CHAR = /["{}[\]]/g;

type ProtobufMode = 'tag' | 'length' | 'payload' | 'skip-varint' | 'skip-bytes';

class ProtobufResourceFrameParser {
  private mode: ProtobufMode = 'tag';
  private varintValue = 0n;
  private varintShift = 0n;
  private varintBytes = 0;
  private fieldNumber = 0;
  private capturePayload = false;
  private remainingBytes = 0;
  private payloadParts: Uint8Array[] = [];
  private payloadBytes = 0;

  *push(chunk: Uint8Array): Generator<Uint8Array> {
    let offset = 0;
    while (offset < chunk.byteLength) {
      if (this.mode === 'payload' || this.mode === 'skip-bytes') {
        const consumed = Math.min(this.remainingBytes, chunk.byteLength - offset);
        if (this.mode === 'payload' && consumed > 0) {
          const part = chunk.subarray(offset, offset + consumed);
          this.payloadParts.push(part);
          this.payloadBytes += consumed;
        }
        offset += consumed;
        this.remainingBytes -= consumed;
        if (this.remainingBytes === 0) {
          if (this.mode === 'payload') {
            yield concatBytes(this.payloadParts, this.payloadBytes);
          }
          this.resetField();
        }
        continue;
      }

      const byte = chunk[offset++]!;
      const complete = this.consumeVarintByte(byte);
      if (!complete) continue;
      const value = this.takeVarint();
      if (this.mode === 'tag') {
        this.fieldNumber = Number(value >> 3n);
        const wireType = Number(value & 0x7n);
        if (this.fieldNumber <= 0) throw new Error('invalid OTLP protobuf field number');
        if (wireType === 0) {
          this.mode = 'skip-varint';
        } else if (wireType === 1) {
          this.mode = 'skip-bytes';
          this.remainingBytes = 8;
        } else if (wireType === 2) {
          this.mode = 'length';
        } else if (wireType === 5) {
          this.mode = 'skip-bytes';
          this.remainingBytes = 4;
        } else {
          throw new Error(`unsupported OTLP protobuf wire type: ${wireType}`);
        }
      } else if (this.mode === 'length') {
        if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
          throw new Error('OTLP protobuf resource length exceeds safe integer range');
        }
        this.remainingBytes = Number(value);
        this.capturePayload = this.fieldNumber === 1;
        this.mode = this.capturePayload ? 'payload' : 'skip-bytes';
        this.payloadParts = [];
        this.payloadBytes = 0;
        if (this.remainingBytes === 0) {
          if (this.capturePayload) yield new Uint8Array();
          this.resetField();
        }
      } else {
        this.resetField();
      }
    }
  }

  finish(): void {
    if (this.mode !== 'tag' || this.varintBytes !== 0) {
      throw new Error('invalid OTLP protobuf: incomplete field');
    }
  }

  private consumeVarintByte(byte: number): boolean {
    if (this.varintBytes >= 10) throw new Error('invalid OTLP protobuf varint');
    this.varintValue |= BigInt(byte & 0x7f) << this.varintShift;
    this.varintShift += 7n;
    this.varintBytes += 1;
    return (byte & 0x80) === 0;
  }

  private takeVarint(): bigint {
    const value = this.varintValue;
    this.varintValue = 0n;
    this.varintShift = 0n;
    this.varintBytes = 0;
    return value;
  }

  private resetField(): void {
    this.mode = 'tag';
    this.fieldNumber = 0;
    this.capturePayload = false;
    this.remainingBytes = 0;
    this.payloadParts = [];
    this.payloadBytes = 0;
  }
}

function wrapProtobufResource(payload: Uint8Array): Uint8Array {
  const length = encodeVarint(payload.byteLength);
  const framed = new Uint8Array(1 + length.byteLength + payload.byteLength);
  framed[0] = 0x0a;
  framed.set(length, 1);
  framed.set(payload, 1 + length.byteLength);
  return framed;
}

function encodeVarint(value: number): Uint8Array {
  let remaining = BigInt(value);
  const bytes: number[] = [];
  do {
    let byte = Number(remaining & 0x7fn);
    remaining >>= 7n;
    if (remaining > 0n) byte |= 0x80;
    bytes.push(byte);
  } while (remaining > 0n);
  return Uint8Array.from(bytes);
}

function concatBytes(parts: readonly Uint8Array[], totalBytes: number): Uint8Array {
  if (parts.length === 1 && parts[0]?.byteLength === totalBytes) {
    return new Uint8Array(parts[0]);
  }
  const output = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

function isJsonWhitespace(value: string): boolean {
  return value === ' ' || value === '\n' || value === '\r' || value === '\t';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
