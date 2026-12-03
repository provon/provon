/**
 * Blob content fingerprint, shared by the Node filesystem store and the
 * Cloudflare R2 store.
 *
 * This is a non-cryptographic digest for change detection and idempotent
 * de-duplication; it is NOT a cryptographic hash and must not be replaced with
 * a crypto.subtle digest. The algorithm stays byte-for-byte identical to the
 * historical implementation: two 32-bit rolling hashes — h1 starts at the
 * FNV-1a seed 0x811c9dc5 and multiplies by 0x01000193; h2 starts at 0x01000193
 * and multiplies by 0x811c9dc5 — each emitting 8 lowercase hex chars joined
 * into a 16-char hex string.
 *
 * The output is independent of chunk boundaries: feeding the whole byte range
 * at once and streaming it through several update calls yield the same digest,
 * so Node Transform pipelines and R2 multipart uploads can hash while reading.
 */

/** One-shot digest; the string is UTF-8 encoded before hashing. */
export function stableContentFingerprint(input: string): string {
  return fingerprintBytes(new TextEncoder().encode(input));
}

/** One-shot digest: strings are UTF-8 encoded; binary input is hashed byte-for-byte. */
export function stableBlobFingerprint(input: string | Uint8Array): string {
  return fingerprintBytes(typeof input === 'string' ? new TextEncoder().encode(input) : input);
}

/** Incremental fingerprint: call update per chunk during streaming uploads, then digest(); empty chunks do not change the output. */
export class StableContentHasher {
  private h1 = 0x811c9dc5;
  private h2 = 0x01000193;

  update(input: Uint8Array): void {
    for (const code of input) {
      this.h1 ^= code;
      this.h1 = Math.imul(this.h1, 0x01000193);
      this.h2 ^= code;
      this.h2 = Math.imul(this.h2, 0x811c9dc5);
    }
  }

  digest(): string {
    return `${(this.h1 >>> 0).toString(16).padStart(8, '0')}${(this.h2 >>> 0)
      .toString(16)
      .padStart(8, '0')}`;
  }
}

function fingerprintBytes(input: Uint8Array): string {
  const hasher = new StableContentHasher();
  hasher.update(input);
  return hasher.digest();
}
