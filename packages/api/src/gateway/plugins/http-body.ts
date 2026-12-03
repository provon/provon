import { jsonErrorResponse } from '../../http/hono/responses.js';
import { multipartFormFieldText } from '@provon/gateway/http/multipart-form';

export function isTextualGatewayResponse(headers: Headers): boolean {
  const contentType = headers.get('content-type')?.toLowerCase();
  if (!contentType) return true;
  return (
    contentType.includes('application/json') ||
    contentType.includes('text/') ||
    contentType.includes('application/x-ndjson') ||
    contentType.includes('+json')
  );
}

export function isTextualGatewayRequest(headers: Headers): boolean {
  const contentType = headers.get('content-type')?.toLowerCase();
  if (!contentType) return true;
  if (contentType.includes('multipart/form-data')) return false;
  if (contentType.includes('application/octet-stream')) return false;
  return (
    contentType.includes('application/json') ||
    contentType.includes('application/x-www-form-urlencoded') ||
    contentType.includes('text/') ||
    contentType.includes('+json')
  );
}

export function isGatewayEventStreamResponse(headers: Headers): boolean {
  return headers.get('content-type')?.toLowerCase().includes('text/event-stream') ?? false;
}

export async function readRequestBody(
  request: Request,
  maxBytes: number,
): Promise<{ bodyText: string; bodyBytes: Uint8Array } | Response> {
  const contentEncoding = request.headers.get('content-encoding');
  if (contentEncoding && contentEncoding.toLowerCase() !== 'identity') {
    return jsonErrorResponse(
      415,
      'UNSUPPORTED_CONTENT_ENCODING',
      'compressed gateway request bodies are not supported',
    );
  }
  const contentLength = parseContentLength(request.headers);
  if (contentLength !== null && contentLength > maxBytes) {
    return jsonErrorResponse(413, 'BODY_TOO_LARGE', `request body exceeds ${maxBytes} bytes`);
  }
  const bodyBytes = await readByteStreamWithLimit(request.body, maxBytes);
  if (bodyBytes instanceof Error) {
    return jsonErrorResponse(413, 'BODY_TOO_LARGE', `request body exceeds ${maxBytes} bytes`);
  }
  return { bodyBytes, bodyText: requestBodyTextFromBytes(request.headers, bodyBytes) };
}

export async function readTextStreamWithLimit(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<string | Error> {
  if (!body) return '';
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return new Error('body too large');
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
  } finally {
    reader.releaseLock();
  }
  return chunks.join('');
}

export function parseContentLength(headers: Headers): number | null {
  const value = headers.get('content-length');
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function requestBodyTextFromBytes(headers: Headers, bodyBytes: Uint8Array): string {
  const contentType = headers.get('content-type')?.toLowerCase() ?? '';
  if (contentType.includes('application/octet-stream')) return '';
  if (contentType.includes('multipart/form-data')) {
    const model = multipartFormFieldText(bodyBytes, 'model');
    return model ? new URLSearchParams({ model }).toString() : '';
  }
  return new TextDecoder().decode(bodyBytes);
}

async function readByteStreamWithLimit(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array | Error> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return new Error('body too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
