import { describe, expect, it } from 'vitest';
import {
  createSseUnmaskTransform,
  createClientUnmaskTransform,
  responseWithClientUnmask,
  type ClientUnmaskRedactor,
} from './client-unmask.js';

/**
 * Local stub of the redaction-token codec seam. The real token grammar and
 * fragment carry are covered by the guardrails package tests; here we only
 * model the `<EMAIL_ADDRESS_N>` tokens the framing cases need.
 */
function emailRedactor(restorable: Record<string, string>): ClientUnmaskRedactor {
  const completeToken = /<EMAIL_ADDRESS_\d+>/g;
  return {
    restore(text) {
      return text.replace(completeToken, (token) => restorable[token] ?? token);
    },
    hasDanglingToken(text) {
      return text.replace(completeToken, '').includes('<EMAIL');
    },
    createRestoreStream() {
      return {
        transform: (chunk) => this.restore(chunk),
        flush: () => '',
      };
    },
  };
}

function inputEmailRedactor(value = 'ada@example.com'): ClientUnmaskRedactor {
  return emailRedactor({ '<EMAIL_ADDRESS_1>': value });
}

describe('createSseUnmaskTransform', () => {
  it('decodes split UTF-8 bytes and restores only the client response', async () => {
    const redactor = inputEmailRedactor();
    const transform = createClientUnmaskTransform(redactor, false);
    const bytes = new TextEncoder().encode('你 <EMAIL_ADDRESS_1>');
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, 1));
        c.enqueue(bytes.slice(1));
        c.close();
      },
    });
    const response = responseWithClientUnmask(
      new Response(body, { headers: { 'content-length': String(bytes.length) } }),
      transform,
    );
    expect(response.headers.has('content-length')).toBe(false);
    expect(await response.text()).toBe('你 ada@example.com');
  });
  it('restores a complete token inside one SSE event and preserves framing', () => {
    const restore = createSseUnmaskTransform(inputEmailRedactor());
    const event = 'data: {"choices":[{"delta":{"content":"Send to <EMAIL_ADDRESS_1>."}}]}\n\n';
    expect(restore.transform(event)).toBe(
      'data: {"choices":[{"delta":{"content":"Send to ada@example.com."}}]}\n\n',
    );
    expect(restore.flush()).toBe('');
  });

  it('merges a token split across two SSE events into one structurally valid event', () => {
    const restore = createSseUnmaskTransform(inputEmailRedactor());
    const first = 'data: {"choices":[{"delta":{"content":"Send to <EMAIL_ADD"}}]}\n\n';
    const second = 'data: {"choices":[{"delta":{"content":"RESS_1> please."}}]}\n\n';

    expect(restore.transform(first)).toBe('');
    const merged = restore.transform(second);
    // One surviving event whose single text leaf holds the joined, restored text.
    expect(merged).toBe(
      'data: {"choices":[{"delta":{"content":"Send to ada@example.com please."}}]}\n\n',
    );
    expect(restore.flush()).toBe('');
  });

  it('buffers a partial event until its boundary arrives', () => {
    const restore = createSseUnmaskTransform(inputEmailRedactor());
    expect(restore.transform('data: {"choices":[{"delta":{"content":"hi <EMAIL_ADDRESS_1>')).toBe(
      '',
    );
    expect(restore.transform('."}}]}\n\n')).toBe(
      'data: {"choices":[{"delta":{"content":"hi ada@example.com."}}]}\n\n',
    );
  });

  it('passes non-JSON events through without structural invention', () => {
    const restore = createSseUnmaskTransform(inputEmailRedactor());
    expect(restore.transform('data: [DONE]\n\n')).toBe('data: [DONE]\n\n');
  });

  it('flushes a never-closed held event verbatim instead of emitting partial JSON', () => {
    const restore = createSseUnmaskTransform(inputEmailRedactor());
    const held = 'data: {"choices":[{"delta":{"content":"Send to <EMAIL_ADD"}}]}\n\n';
    expect(restore.transform(held)).toBe('');
    expect(restore.flush()).toBe(held);
  });

  it('does not restore model-produced tokens that were never caller-submitted', () => {
    const redactor = emailRedactor({ '<EMAIL_ADDRESS_1>': 'ada@example.com' });
    const restore = createSseUnmaskTransform(redactor);
    const event =
      'data: {"choices":[{"delta":{"content":"<EMAIL_ADDRESS_1> and <EMAIL_ADDRESS_2>"}}]}\n\n';
    expect(restore.transform(event)).toBe(
      'data: {"choices":[{"delta":{"content":"ada@example.com and <EMAIL_ADDRESS_2>"}}]}\n\n',
    );
  });
});
