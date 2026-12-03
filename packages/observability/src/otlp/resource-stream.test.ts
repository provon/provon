import { describe, expect, it } from 'vitest';
import {
  OtlpStreamSizeLimitError,
  streamOtlpJsonResourceEnvelopes,
  streamOtlpProtobufResourceFrames,
} from './resource-stream.js';

describe('OTLP resource streaming', () => {
  it('streams JSON resources across arbitrary chunk boundaries', async () => {
    const payload = JSON.stringify({
      partialSuccess: { rejectedSpans: 0 },
      resourceSpans: [
        {
          resource: { attributes: [{ key: 'text', value: { stringValue: 'a } ] \\" b中' } }] },
          scopeSpans: [],
        },
        { resource: { attributes: [] }, scopeSpans: [] },
      ],
    });

    const frames = await collect(
      streamOtlpJsonResourceEnvelopes(
        byteStream(new TextEncoder().encode(payload), 1),
        'traces',
        10_000,
      ),
    );

    expect(frames).toHaveLength(2);
    const firstResource = (frames[0]!.value as { resourceSpans: unknown[] }).resourceSpans[0];
    expect(frames[0]!.sizeBytes).toBe(
      new TextEncoder().encode(JSON.stringify(firstResource)).byteLength,
    );
    expect(frames.map((frame) => frame.value)).toEqual([
      {
        resourceSpans: [
          {
            resource: {
              attributes: [{ key: 'text', value: { stringValue: 'a } ] \\" b中' } }],
            },
            scopeSpans: [],
          },
        ],
      },
      {
        resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [] }],
      },
    ]);
  });

  it('enforces the decoded JSON byte limit while streaming', async () => {
    const payload = new TextEncoder().encode('{"resourceLogs":[]}');

    await expect(
      collect(streamOtlpJsonResourceEnvelopes(byteStream(payload, 2), 'logs', 4)),
    ).rejects.toBeInstanceOf(OtlpStreamSizeLimitError);
  });

  it('rejects oversized top-level property names without retaining the full key', async () => {
    const payload = new TextEncoder().encode(
      JSON.stringify({ ['x'.repeat(257)]: null, resourceSpans: [] }),
    );

    await expect(
      collect(streamOtlpJsonResourceEnvelopes(byteStream(payload, 1), 'traces', 10_000)),
    ).rejects.toThrow('top-level property exceeds 256 characters');
  });

  it('frames protobuf resource messages and skips unrelated fields', async () => {
    const payload = concat([
      protobufBytesField(1, new Uint8Array([1, 2])),
      protobufBytesField(2, new Uint8Array([9])),
      protobufBytesField(1, new Uint8Array([3, 4, 5])),
    ]);

    const frames = await collect(streamOtlpProtobufResourceFrames(byteStream(payload, 1), 10_000));

    expect(frames.map((frame) => [...frame.value])).toEqual([
      [...protobufBytesField(1, new Uint8Array([1, 2]))],
      [...protobufBytesField(1, new Uint8Array([3, 4, 5]))],
    ]);
    expect(frames.map((frame) => frame.sizeBytes)).toEqual([2, 3]);
  });

  it('rejects incomplete protobuf frames', async () => {
    const payload = new Uint8Array([0x0a, 0x03, 0x01]);

    await expect(
      collect(streamOtlpProtobufResourceFrames(byteStream(payload, 1), 10_000)),
    ).rejects.toThrow('incomplete field');
  });
});

async function collect<T>(values: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const value of values) out.push(value);
  return out;
}

function byteStream(bytes: Uint8Array, chunkBytes: number): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.byteLength; offset += chunkBytes) {
        controller.enqueue(bytes.slice(offset, offset + chunkBytes));
      }
      controller.close();
    },
  });
}

function protobufBytesField(fieldNumber: number, value: Uint8Array): Uint8Array {
  return concat([encodeVarint((fieldNumber << 3) | 2), encodeVarint(value.byteLength), value]);
}

function encodeVarint(value: number): Uint8Array {
  const bytes: number[] = [];
  let remaining = value;
  do {
    let byte = remaining & 0x7f;
    remaining >>>= 7;
    if (remaining > 0) byte |= 0x80;
    bytes.push(byte);
  } while (remaining > 0);
  return Uint8Array.from(bytes);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}
