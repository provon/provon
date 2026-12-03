import { describe, expect, it } from 'vitest';
import { multipartFormFieldText, replaceMultipartFormField } from './multipart-form.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

describe('multipart form fields', () => {
  it('reads a field value between CRLF boundaries', () => {
    const body = encoder.encode(
      '--boundary\r\nContent-Disposition: form-data; name="model"\r\n\r\ngpt-image-1\r\n--boundary--\r\n',
    );

    expect(multipartFormFieldText(body, 'model')).toBe('gpt-image-1');
  });

  it('reads a field value between LF boundaries', () => {
    const body = encoder.encode(
      '--boundary\nContent-Disposition: form-data; name="model"\n\nsora-2\n--boundary--\n',
    );

    expect(multipartFormFieldText(body, 'model')).toBe('sora-2');
  });

  it('replaces a field value and keeps the surrounding bytes', () => {
    const body = encoder.encode(
      '--b\r\nContent-Disposition: form-data; name="model"\r\n\r\nopenai/gpt-image-1\r\n--b\r\n\r\npayload\r\n--b--\r\n',
    );

    const replaced = replaceMultipartFormField(body, 'model', 'gpt-image-1');

    expect(replaced).toBeDefined();
    expect(multipartFormFieldText(replaced!, 'model')).toBe('gpt-image-1');
    expect(decoder.decode(replaced!)).toContain('payload');
  });

  it('reports a missing field instead of rewriting the body', () => {
    const body = encoder.encode(
      '--b\r\nContent-Disposition: form-data; name="prompt"\r\n\r\nhi\r\n--b--\r\n',
    );

    expect(multipartFormFieldText(body, 'model')).toBeNull();
    expect(replaceMultipartFormField(body, 'model', 'gpt-image-1')).toBeUndefined();
  });
});
