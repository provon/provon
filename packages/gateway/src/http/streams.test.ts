import { describe, expect, it } from 'vitest';
import { lineTransform, sseData, sseTransform } from './streams.js';

const encoder = new TextEncoder();

describe('HTTP stream transforms', () => {
  it('parses SSE blocks split across input chunks', async () => {
    const output = await transformedText(
      ['data: first\r\n', '\r\n', 'data: second\n\n'],
      sseTransform(
        (block) => [`${block}\n`],
        () => [],
      ),
    );

    expect(output).toBe('data: first\ndata: second\n');
  });

  it('rejects an SSE block that exceeds the frame limit', async () => {
    await expect(
      transformedText(
        ['x'.repeat(1024 * 1024 + 1)],
        sseTransform(
          (block) => [block],
          () => [],
        ),
      ),
    ).rejects.toThrow(/SSE block exceeds/);
  });

  it('rejects an NDJSON line that exceeds the frame limit', async () => {
    await expect(
      transformedText(
        ['x'.repeat(1024 * 1024 + 1)],
        lineTransform(
          (line) => [line],
          () => [],
        ),
      ),
    ).rejects.toThrow(/NDJSON line exceeds/);
  });

  it('extracts only the data lines of an SSE block', () => {
    expect(sseData('event: response.output_text.delta\ndata: {"delta":"Hi"}')).toBe(
      '{"delta":"Hi"}',
    );
    expect(sseData('data: [DONE]')).toBe('[DONE]');
    expect(sseData('data: first\ndata: second')).toBe('first\nsecond');
    expect(sseData('event: ping')).toBe('');
  });
});

async function transformedText(
  chunks: readonly string[],
  transform: TransformStream<Uint8Array, Uint8Array>,
): Promise<string> {
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(source.pipeThrough(transform)).text();
}
