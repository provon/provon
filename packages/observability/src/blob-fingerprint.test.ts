import { describe, expect, it } from 'vitest';
import {
  StableContentHasher,
  stableBlobFingerprint,
  stableContentFingerprint,
} from './blob-fingerprint.js';

/** Baseline 54-byte chunk-independence payload (ASCII, byte-for-byte reproducible). */
const CHUNK_PAYLOAD = 'chunk-independence-payload-0123456789-abcdefghijklmnop';
const CHUNK_PAYLOAD_DIGEST = '6b3acfa7d7a43c97';

describe('Blob content fingerprint', () => {
  it('empty input yields the fixed seed-pair digest', () => {
    expect(stableBlobFingerprint('')).toBe('811c9dc501000193');
    expect(stableBlobFingerprint(new Uint8Array(0))).toBe('811c9dc501000193');
  });

  it('golden vectors for common inputs stay byte-for-byte stable', () => {
    expect(stableContentFingerprint('provon')).toBe('ef632ea3b705be59');
    expect(stableBlobFingerprint('blob payload')).toBe('5b964514e1a34946');
    expect(stableBlobFingerprint('stable content')).toBe('9f9d7ffb2fbb784b');
    expect(stableBlobFingerprint(new Uint8Array([1, 2, 3, 255, 0]))).toBe('4203b974ee0c5258');
    // Non-ASCII text is hashed as UTF-8 bytes.
    expect(stableBlobFingerprint('测试你好')).toBe('5f69f7b5ee5402b1');
    expect(stableBlobFingerprint('こんにちは世界')).toBe('eaaceba73ab18fe7');
    expect(stableBlobFingerprint('안녕하세요 여러분')).toBe('990e170dae56a4e1');
    expect(stableBlobFingerprint('مرحبا بالعالم')).toBe('9b8b235fc0bbb9f1');
    expect(stableBlobFingerprint('cafétéria naïve señor ñ')).toBe('07db546eb81fe486');
  });

  it('string and equivalent UTF-8 bytes produce the same digest', () => {
    const bytes = new TextEncoder().encode('blob payload');
    expect(stableBlobFingerprint('blob payload')).toBe(stableBlobFingerprint(bytes));
  });

  it('digest differs for different casing', () => {
    expect(stableBlobFingerprint('provon')).not.toBe(stableBlobFingerprint('Provon'));
  });

  it('incremental chunked digest matches the one-shot digest (boundary independent)', () => {
    const payload = new TextEncoder().encode(CHUNK_PAYLOAD);
    expect(stableBlobFingerprint(payload)).toBe(CHUNK_PAYLOAD_DIGEST);
    expect(payload.byteLength).toBe(54);

    const chunkings: number[][] = [
      [54],
      [1, 54],
      [7, 54],
      [13, 40, 54],
      [3, 9, 22, 54],
      [1, 2, 3, 5, 8, 13, 21, 34, 54],
    ];
    for (const ends of chunkings) {
      const hasher = new StableContentHasher();
      let cursor = 0;
      for (const end of ends) {
        hasher.update(payload.subarray(cursor, end));
        cursor = end;
      }
      expect(hasher.digest()).toBe(CHUNK_PAYLOAD_DIGEST);
    }
  });

  it('interleaved empty chunks do not change the digest', () => {
    const payload = new TextEncoder().encode(CHUNK_PAYLOAD);
    const hasher = new StableContentHasher();
    hasher.update(payload.subarray(0, 5));
    hasher.update(new Uint8Array(0));
    hasher.update(payload.subarray(5, 12));
    hasher.update(new Uint8Array(0));
    hasher.update(payload.subarray(12));
    expect(hasher.digest()).toBe(CHUNK_PAYLOAD_DIGEST);
  });

  it('two-part incremental assembly matches the whole-content digest', () => {
    const hasher = new StableContentHasher();
    hasher.update(new TextEncoder().encode('stable '));
    hasher.update(new TextEncoder().encode('content'));
    expect(hasher.digest()).toBe('9f9d7ffb2fbb784b');
  });

  it('digest is always 16 lowercase hex chars', () => {
    for (const input of [
      '',
      'a',
      '测试',
      '🚀🚀',
      'こんにちは',
      '안녕하세요',
      'مرحبا',
      'cafétéria ñ',
      CHUNK_PAYLOAD,
    ]) {
      expect(stableBlobFingerprint(input)).toMatch(/^[0-9a-f]{16}$/);
    }
  });
});
