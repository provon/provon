import { describe, expect, it } from 'vitest';
import { arrayBufferForBody } from './body.js';

describe('body bytes', () => {
  it('reuses a buffer the bytes fully own', () => {
    const bytes = new Uint8Array([1, 2, 3]);

    expect(arrayBufferForBody(bytes)).toBe(bytes.buffer);
  });

  it('slices a view that only covers part of its buffer', () => {
    const backing = new Uint8Array([0, 1, 2, 3, 4]);
    const view = backing.subarray(1, 4);

    const body = arrayBufferForBody(view);

    expect(body).not.toBe(backing.buffer);
    expect(new Uint8Array(body)).toEqual(new Uint8Array([1, 2, 3]));
  });
});
