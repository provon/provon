import { describe, expect, it } from 'vitest';
import {
  readRequestBody,
  readTextStreamWithLimit,
  isTextualGatewayRequest,
  isTextualGatewayResponse,
  isGatewayEventStreamResponse,
  parseContentLength,
} from './http-body.js';

describe('HTTP body handling', () => {
  it('recognizes binary requests, textual responses and event streams', () => {
    expect(
      isTextualGatewayRequest(new Headers({ 'content-type': 'application/octet-stream' })),
    ).toBe(false);
    expect(
      isTextualGatewayResponse(new Headers({ 'content-type': 'application/problem+json' })),
    ).toBe(true);
    expect(isGatewayEventStreamResponse(new Headers({ 'content-type': 'text/event-stream' }))).toBe(
      true,
    );
    expect(parseContentLength(new Headers({ 'content-length': '-1' }))).toBeNull();
  });
  it('rejects compressed requests without decoding the body', async () => {
    const result = await readRequestBody(
      new Request('https://gateway.test', {
        method: 'POST',
        body: 'x',
        headers: { 'content-encoding': 'gzip' },
      }),
      10,
    );
    expect(result).toBeInstanceOf(Response);
    if (result instanceof Response) expect(result.status).toBe(415);
  });
  it('rejects a streamed body that exceeds the byte budget', async () => {
    const body = new Response('abcdef').body;
    expect(await readTextStreamWithLimit(body, 5)).toBeInstanceOf(Error);
  });
  it('preserves UTF-8 characters split across chunks', async () => {
    const bytes = new TextEncoder().encode('你好');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 1));
        controller.enqueue(bytes.slice(1));
        controller.close();
      },
    });
    expect(await readTextStreamWithLimit(body, 6)).toBe('你好');
  });

  it.each([
    ['こんにちは', 'kana greeting'],
    ['안녕하세요', 'Hangul greeting'],
    ['مرحبا', 'Arabic greeting'],
    ['café', 'accented Latin word'],
    ['🌐', 'astral codepoint'],
  ])('preserves split multibyte text for %s (%s)', async (text) => {
    const bytes = new TextEncoder().encode(text);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 1));
        controller.enqueue(bytes.slice(1));
        controller.close();
      },
    });
    expect(await readTextStreamWithLimit(body, bytes.byteLength)).toBe(text);
  });
});
