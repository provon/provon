import { describe, expect, it } from 'vitest';
import { RedactionTokens } from '@provon/guardrails/sensitive/redaction-tokens';
import {
  createSseUnmaskTransform,
  createClientUnmaskTransform,
  responseWithClientUnmask,
} from './client-unmask.js';

function vaultWithInputEmail(value = 'ada@example.com'): RedactionTokens {
  const vault = new RedactionTokens();
  vault.assign({ category: 'email', value }, 'input');
  return vault;
}

describe('createSseUnmaskTransform', () => {
  it('decodes split UTF-8 bytes and restores only the client response', async () => {
    const vault = vaultWithInputEmail();
    const transform = createClientUnmaskTransform(vault, false);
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
    const restore = createSseUnmaskTransform(vaultWithInputEmail());
    const event = 'data: {"choices":[{"delta":{"content":"Send to <EMAIL_ADDRESS_1>."}}]}\n\n';
    expect(restore.transform(event)).toBe(
      'data: {"choices":[{"delta":{"content":"Send to ada@example.com."}}]}\n\n',
    );
    expect(restore.flush()).toBe('');
  });

  it('merges a token split across two SSE events into one structurally valid event', () => {
    const restore = createSseUnmaskTransform(vaultWithInputEmail());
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
    const restore = createSseUnmaskTransform(vaultWithInputEmail());
    expect(restore.transform('data: {"choices":[{"delta":{"content":"hi <EMAIL_ADDRESS_1>')).toBe(
      '',
    );
    expect(restore.transform('."}}]}\n\n')).toBe(
      'data: {"choices":[{"delta":{"content":"hi ada@example.com."}}]}\n\n',
    );
  });

  it('passes non-JSON events through without structural invention', () => {
    const restore = createSseUnmaskTransform(vaultWithInputEmail());
    expect(restore.transform('data: [DONE]\n\n')).toBe('data: [DONE]\n\n');
  });

  it('flushes a never-closed held event verbatim instead of emitting partial JSON', () => {
    const restore = createSseUnmaskTransform(vaultWithInputEmail());
    const held = 'data: {"choices":[{"delta":{"content":"Send to <EMAIL_ADD"}}]}\n\n';
    expect(restore.transform(held)).toBe('');
    expect(restore.flush()).toBe(held);
  });

  it('does not restore model-produced tokens that were never caller-submitted', () => {
    const vault = new RedactionTokens();
    vault.assign({ category: 'email', value: 'ada@example.com' }, 'input');
    vault.assign({ category: 'email', value: 'grace@example.org' }, 'output');
    const restore = createSseUnmaskTransform(vault);
    const event =
      'data: {"choices":[{"delta":{"content":"<EMAIL_ADDRESS_1> and <EMAIL_ADDRESS_2>"}}]}\n\n';
    expect(restore.transform(event)).toBe(
      'data: {"choices":[{"delta":{"content":"ada@example.com and <EMAIL_ADDRESS_2>"}}]}\n\n',
    );
  });
});
